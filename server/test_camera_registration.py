"""Regression tests for unstable camera poses in oblique court views."""

import cv2
import numpy as np

from server.player_model.camera import Camera, project


def _gym():
    rng = np.random.default_rng(42)
    image = np.full((360, 640, 3), [42, 94, 130], np.uint8)
    image[:160] = rng.integers(30, 220, size=(160, 640, 3), dtype=np.uint8)
    for x in range(-150, 750, 95):
        cv2.line(image, (round(x * 0.55 + 117), 180), (x, 360), (255, 255, 255), 2)
    for y in [190, 201, 252, 304, 339]:
        cv2.line(image, (0, y), (640, y + 7), (255, 255, 255), 2)
    return image


def test_registration_in_resized_coordinates_survives_zoom_and_pan():
    reference = _gym()
    camera = Camera(cv2.resize(reference, (1920, 1080)), [])
    quad = np.float32([[0, 0], [640, 0], [640, 360], [0, 360]])
    point = np.array([0.63, 0.69])
    size = np.array([640, 360])
    for offset in [0, 5, 11, 19, 24, 16, 6, 0]:
        target = quad + np.float32([[offset, 0], [offset + 2, 4], [offset + 9, -6], [offset - 3, -5]])
        motion = cv2.getPerspectiveTransform(quad, target)
        tilted = cv2.warpPerspective(reference, motion, tuple(size))
        pose = camera.align(cv2.resize(tilted, (1920, 1080)), [])
        assert pose is not None
        current = project(motion, point * size) / size
        np.testing.assert_allclose(project(pose, current), point, atol=0.008)


def test_coarse_alignment_on_ceiling_cannot_override_a_lost_floor(monkeypatch):
    reference = _gym()
    camera = Camera(reference, [])
    assert camera.align(reference, []) is not None
    # The upper scene still agrees perfectly. Most court lines have moved.
    bad = reference.copy()
    bad[165:] = cv2.warpAffine(bad[165:], np.float32([[1, 0, 20], [0, 1, 16]]), (640, 195))
    monkeypatch.setattr(camera, "_coarse", lambda *args: np.eye(3))
    monkeypatch.setattr(camera, "_refine", lambda *args, **kwargs: None)
    assert camera.align(bad, []) is None
    assert camera.align(reference, []) is not None


def test_temporary_recovery_tracks_the_camera_and_cannot_refresh_itself(monkeypatch):
    reference = _gym()
    camera = Camera(reference, [])
    assert camera.align(reference, []) is not None
    anchor = camera.recent
    monkeypatch.setattr(camera, "_register", lambda *args: None)
    for dx in (4, 8, 13):
        shifted = cv2.warpAffine(reference, np.float32([[1, 0, dx], [0, 1, -2]]), (640, 360))
        pose = camera.align(shifted, [])
        assert pose is not None
        current = [0.5 + dx / 640, 0.65 - 2 / 360]
        np.testing.assert_allclose(project(pose, current), [0.5, 0.65], atol=0.006)
        assert camera.recent is anchor
    for _ in range(25):
        assert camera.align(np.zeros_like(reference), []) is None
    assert camera.recent is None
    assert camera.align(shifted, []) is None
