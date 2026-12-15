"""Opt-in video analysis. Stored reports keep their original interpretation."""

import os

PROFILE = "court-v22"


def experimental():
    return os.getenv("BADMINTON_EXPERIMENTAL_VISION") == "1"
