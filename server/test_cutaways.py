import numpy as np
import pytest

from server.player_model.portrait import _registered


def probes(valid, cuts):
    called = []
    images = [(j / 10, np.zeros((2, 2), np.uint8), j) for j in range(45)]

    def register(image, index):
        called.append(index)
        if index in valid:
            return np.eye(3)

    result = list(_registered(images, cuts, register))
    return called, [i for t, image, i, m in result]


@pytest.mark.parametrize("cuts", [(), (0.2,), (-10.0, -9.0)])
def test_an_unbracketed_gap_is_scanned_at_original_cadence(cuts):
    called, output = probes({5, 40}, cuts)
    assert called == list(range(45))
    assert output == [5, 40]


def test_short_buffer_is_checked_when_the_camera_returns():
    called, output = probes(set(range(18, 45)), (0.2, 4.2))
    assert len(called) < 45
    assert output == list(range(18, 45))
    assert len(called) == len(set(called))


def test_edited_insert_with_no_registration_does_not_trigger_a_dense_second_scan():
    called, output = probes(set(), (0.1, 4.3))
    assert not output
    assert len(called) < 23
    assert all(i in called for i in (0, 1, 2, 43, 44))


def test_a_wall_registration_without_the_projected_grid_is_rejected():
    import cv2

    from server.player_model.camera import homography
    from server.player_model.net_check import registered_floor
    from server.test_net_check import _low_angle

    corners, samples = _low_angle(0, 0.0)
    floor = homography(corners)
    im = cv2.cvtColor(samples[0].gray, cv2.COLOR_GRAY2BGR)
    assert registered_floor(im, floor)
    assert not registered_floor(np.zeros_like(im), floor)
    assert not registered_floor(im, np.zeros((3, 3)))
    shifted = floor @ np.array([[1.0, 0.0, 0.04], [0.0, 1.0, 0.07], [0.0, 0.0, 1.0]])
    assert not registered_floor(im, shifted)
