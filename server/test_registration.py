"""The accelerated portrait matcher must keep the original descriptor indices."""

import os

import cv2
import numpy as np
import pytest

from server.player_model import portrait


def _fixture():
    random = np.random.default_rng(42)
    f = random.integers(0, 128, (379, 128)).astype(np.float32)
    g = random.integers(0, 128, (313, 128)).astype(np.float32)
    f[0] = f[1]
    g[0] = f[1]  # Tied best distances of zero must be rejected.
    g[1:111] = f[15:125]
    g[111:141] = f[125:155] + 1
    return g, f


def _expected(g, f):
    good = [
        (a.queryIdx, a.trainIdx)
        for a, b in cv2.BFMatcher().knnMatch(g, f, k=2)
        if a.distance < 0.79 * b.distance
    ]
    return np.asarray(good).T


@pytest.mark.parametrize("device", ["cpu", "cuda"])
def test_acceleration_preserves_feature_matches(device):
    import torch

    if device == "cuda" and (not os.getenv("BADMINTON_TEST_PLAYER_MODEL") or not torch.cuda.is_available()):
        pytest.skip("Optional CUDA registration test")
    g, f = _fixture()
    expected = _expected(g, f)
    assert 0 not in expected[0]
    assert len(expected[0]) >= 140
    np.testing.assert_array_equal(portrait._nearest(g, f, device), expected)


@pytest.mark.parametrize("busy", [False, True])
def test_registration_works_without_a_cuda_session_or_free_memory(monkeypatch, busy):
    import torch

    g, f = _fixture()
    monkeypatch.setattr(torch.cuda, "is_initialized", lambda: busy)

    def unavailable(*args):
        assert busy
        raise torch.cuda.OutOfMemoryError()

    monkeypatch.setattr(portrait, "_nearest", unavailable)
    np.testing.assert_array_equal(portrait._matches(g, f), _expected(g, f))
