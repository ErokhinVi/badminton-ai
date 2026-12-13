import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

from server import shuttle
from server.shuttle_model import weights


class ShuttleTest(unittest.TestCase):
    def test_requires_consistent_motion_without_inventing_missing_positions(self):
        frames = []
        times = [i / 30 for i in range(24)]
        for i in range(len(times)):
            # A bright static distractor wins a per-frame argmax.
            peaks = [shuttle.Peak(i, 300, 204, 0.96, False)]
            if i != 8:
                peaks.append(shuttle.Peak(i, 110 + 7 * i, 85, 0.64, True))
            frames.append(peaks)
        detected = shuttle._flights(frames, times, None, [])
        self.assertEqual(len(detected), 23)
        self.assertNotIn(round(times[8], 5), [p[0] for p in detected])
        for t, x, y, score in detected:
            self.assertAlmostEqual(x, (110.5 + 7 * round(t * 30)) / 512, places=5)
            self.assertAlmostEqual(y, 85.5 / 288, places=5)
            self.assertEqual(score, 0.64)

    def test_disconnected_or_out_of_court_peaks_are_rejected(self):
        t = [i / 30 for i in range(16)]
        jumps = [[shuttle.Peak(i, 100 + 180 * (i % 2), 80, 0.98, True)] for i in range(16)]
        self.assertEqual(shuttle._flights(jumps, t, None, []), [])
        outside = [[shuttle.Peak(i, 12 + 6 * i, 80, 0.98, True)] for i in range(16)]
        court = [[0.56, 0.3], [0.8, 0.3], [0.95, 0.9], [0.4, 0.9]]
        self.assertEqual(shuttle._flights(outside, t, court, []), [])

    def test_slow_background_arc_is_rejected_only_from_oblique_camera(self):
        times = [i / 30 for i in range(15)]
        centred = [[0.10, 0.3], [0.90, 0.3], [0.98, 0.9], [0.02, 0.9]]
        for mirror in [False, True]:
            with self.subTest(mirror=mirror):
                side = [[0.08, 0.4], [0.38, 0.3], [0.96, 0.65], [0.8, 1.4]]
                if mirror:
                    side = [[1 - x, y] for x, y in (side[1], side[0], side[3], side[2])]
                people = [[0.2, k, x, 0.6, None, None, 0.9] for k, x in enumerate([0.25, 0.75])]
                frames = []
                for i in range(15):
                    x = 400 + i * 4
                    frames.append([shuttle.Peak(i, 511 - x if mirror else x, 120 - i, 0.85, True)])
                self.assertEqual(len(shuttle._flights(frames, times, centred, people)), len(times))
                self.assertEqual(shuttle._flights(frames, times, side, people), [])

    def test_arc_near_receiver_is_kept_when_it_continues_a_crossing(self):
        people = [[0.5, k, x, 0.6, None, None, 0.9] for k, x in enumerate([0.2, 0.82])]
        times = [p[0] for p in people]
        crossing = [[i / 30, 0.34 + 0.03 * i, 0.33, 0.7] for i in range(12)]
        end = [[0.5 + i / 30, 0.72 + 0.006 * i, 0.32, 0.7] for i in range(17)]
        self.assertEqual(shuttle._same_court(end, people, times, True), [])
        self.assertEqual(shuttle._same_court(crossing + end, people, times, True), crossing + end)
        # A quick return may have left the receiver's racket during a short gap.
        back = [[1.2 + i / 30, 0.46 - 0.03 * i, 0.29, 0.7] for i in range(10)]
        self.assertEqual(shuttle._same_court(end + back, people, times, True), end + back)

    def test_overhead_clear_and_fast_near_stroke_survive_side_filter(self):
        people = [[0.5, k, x, 0.6, None, None, 0.9] for k, x in enumerate([0.2, 0.8])]
        clear = [[i / 30, 0.63 + i * 0.01, 0.02 + i * 0.015, 0.7] for i in range(12)]
        stroke = [[1 + i / 30, 0.75 + i * 0.02, 0.4, 0.7] for i in range(8)]
        self.assertEqual(shuttle._same_court(clear + stroke, people, [0.5, 0.5], True), clear + stroke)

    def test_static_objects_in_a_moving_camera_are_rejected(self):
        hall = np.random.default_rng(42).integers(0, 115, (288, 512, 3), dtype=np.uint8)
        cv2.circle(hall, (120, 80), 2, (255, 255, 255), -1)
        images = [np.roll(hall, i * 6, axis=1) for i in range(14)]
        peaks = [[(0.9, 120 + 6 * i, 80)] for i in range(len(images))]
        candidates = shuttle._visible(images, peaks)
        self.assertTrue(all(rows and not rows[0][-1] for rows in candidates))

    def test_briefly_uncovered_floor_line_is_not_a_low_shot(self):
        frames = [np.full((288, 512, 3), 50, np.uint8) for _ in range(15)]
        for i in (0, 1, 7, 13, 14):
            cv2.line(frames[i], (130, 226), (190, 250), (240, 240, 240), 2)
        cv2.circle(frames[7], (330, 238), 2, (240, 240, 240), -1)
        peaks = [[] for _ in frames]
        peaks[7] = [(0.92, 160, 238), (0.9, 330, 238)]
        candidates = shuttle._visible(frames, peaks)
        self.assertEqual([(x, moving) for x, _, _, moving in candidates[7]], [(160, False), (330, True)])

    def test_cancellation_reaches_worker_and_propagates(self):
        def wait_for_cancel(path, court, players, update, cancelled):
            update(0.25)
            return cancelled.wait(3)

        def progress(f):
            if f:
                raise InterruptedError("cancelled")

        with patch.object(shuttle, "_analyze", wait_for_cancel), self.assertRaises(InterruptedError):
            shuttle.track("unused", progress)

    def test_weight_download_is_verified_before_replace(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "checkpoint"
            target.write_bytes(b"old")
            with patch.multiple(weights, WEIGHTS=target, SIZE=3, SHA256=hashlib.sha256(b"new").hexdigest()):
                with (
                    patch.object(weights, "urlopen", return_value=io.BytesIO(b"bad")),
                    self.assertRaises(ValueError),
                ):
                    weights.install()
                self.assertEqual(target.read_bytes(), b"old")
                with patch.object(weights, "urlopen", return_value=io.BytesIO(b"new")) as fetch:
                    self.assertEqual(weights.install().read_bytes(), b"new")
                    weights.install()
                    fetch.assert_called_once()
            self.assertEqual(list(Path(temp).iterdir()), [target])
