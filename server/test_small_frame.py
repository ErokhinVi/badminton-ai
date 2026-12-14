"""Small, compressed recordings need a closer look at the far court."""

import numpy as np
import pytest

from server.player_model import pose


def test_grouped_pose_keeps_frames_separate_and_in_order():
    class Detector:
        def run(self, outputs, inputs):
            batch = inputs["input"]
            n = len(batch)
            boxes = np.zeros((n, 2, 5))
            joints = np.zeros((n, 2, 17, 3))
            for i, image in enumerate(batch):
                x = 2 * image[0, 320, 320]
                if x:
                    boxes[i, 0] = [x - 30, 160, x + 30, 465, 0.9]
                    joints[i, 0, :, :] = [x, 430, 0.9]
            return boxes, joints

    images = [np.full((540, 960, 3), x, np.uint8) for x in (100, 0, 200, 125)]
    result = pose.people_batch(Detector(), images)
    assert [len(frame) for frame in result] == [1, 0, 1, 1]
    for frame, image in zip(result, images):
        baseline = pose.people(Detector(), image)
        np.testing.assert_allclose([p.foot for p in frame], [p.foot for p in baseline])


def test_grouped_small_landscape_still_uses_overlapping_crops(monkeypatch):
    crops = []
    monkeypatch.setattr(pose, "_detect", lambda session, image: crops.append(image.shape[1]) or [])
    images = [np.zeros((360, 640, 3), np.uint8)] * 3
    assert pose.people_batch(None, images) == [[], [], []]
    assert crops == [384] * 6


def person(x, confidence):
    return pose.Person(
        np.array([x, 0.72]),
        np.array([x - 0.05, 0.4, x + 0.05, 0.72]),
        np.ones(3),
        [[x, 0.48]],
        confidence,
        0.3,
        0.4,
    )


def test_small_frame_keeps_points_in_original_coordinates(monkeypatch):
    sizes = []

    def detect(_session, image):
        sizes.append(image.shape[:2])
        if image[0, 0, 0] == 0:
            return [person(0.25, 0.84), person(5 / 6, 0.93)]
        return [person(1 / 6, 0.75), person(0.75, 0.9)]

    monkeypatch.setattr(pose, "_detect", detect)
    frame = np.zeros((360, 640, 3), np.uint8)
    frame[:, 200:] = 255
    ps = sorted(pose.people(None, frame), key=lambda p: p.foot[0])
    assert sizes == [(360, 384)] * 2
    assert len(ps) == 3
    for p, x in zip(ps, [0.15, 0.50, 0.85]):
        np.testing.assert_allclose(p.foot, [x, 0.72])
        np.testing.assert_allclose(p.box, [x - 0.03, 0.4, x + 0.03, 0.72])
        np.testing.assert_allclose(p.wrists, [[x, 0.48]])
        assert p.sole == 0.4
    assert ps[1].score == 0.93


@pytest.mark.parametrize("shape", [(1080, 1920), (540, 960), (640, 360), (480, 640)])
def test_hd_and_portrait_inputs_use_one_model_pass(monkeypatch, shape):
    sizes = []

    def detect(_, image):
        sizes.append(image.shape[:2])
        return []

    monkeypatch.setattr(pose, "_detect", detect)
    assert pose.people(None, np.zeros((*shape, 3), np.uint8)) == []
    assert sizes == [shape]


def test_overlapping_people_different_feet_are_not_duplicates(monkeypatch):
    detections = iter([[person(0.76, 0.7)], [person(0.235, 0.8)]])
    monkeypatch.setattr(pose, "_detect", lambda *_: next(detections))
    result = pose.people(None, np.zeros((360, 640, 3), np.uint8))
    assert len(result) == 2


def test_person_cut_by_both_tiles_is_not_lost(monkeypatch):
    sizes = []

    def detect(_, image):
        sizes.append(image.shape[1])
        if image.shape[1] == 640:
            return [person(0.5, 0.9)]
        p = person(0.5, 0.6)
        p.box = np.array([0.56, 0.22, 1.0, 0.9] if len(sizes) == 1 else [0.0, 0.22, 0.44, 0.9])
        return [p]

    monkeypatch.setattr(pose, "_detect", detect)
    result = pose.people(None, np.zeros((360, 640, 3), np.uint8))
    assert len(result) == 1 and result[0].score == 0.9
    assert sizes == [384, 384, 640]
