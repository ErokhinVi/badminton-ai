from server.analysis import _display_shuttle

SIDE = [[0.10, 0.6], [0.30, 0.5], [0.9, 0.7], [0.6, 1.1]]
FRONT = [[0.20, 0.4], [0.80, 0.4], [0.9, 0.9], [0.1, 0.9]]


def crossing():
    return [[1 + i / 30, 0.30 + 0.03 * i, 0.4 - 0.02 * i, 0.8] for i in range(10)]


def flat(t, x=0.60, rise=0.001):
    return [[t + i / 30, x + 0.008 * i, 0.35 - rise * i, 0.7] for i in range(10)]


def display(points, court=SIDE, events=(), viewports=()):
    return _display_shuttle(points, court=court, spans=[(1, 3)], events=events, viewports=viewports)


def test_hide_isolated_background_arc_in_rally_only():
    before, after = flat(0), flat(4)
    other = flat(2)
    visible = before + crossing() + after
    assert display(before + crossing() + other + after) == visible


def test_background_side_follows_camera_and_respects_portrait_crop():
    pts = crossing() + flat(2)
    assert display(pts, court=FRONT) == pts
    assert display(pts, viewports=[(1, 4, 0.3)]) == pts
    mirrored = [[1 - x, y] for x, y in SIDE]
    assert display(pts, court=mirrored) == pts
    left = [[t, 1 - x, y, score] for t, x, y, score in pts]
    assert display(left, court=mirrored) == left[:10]


def test_preserve_returns_contacts_and_vertical_approaches():
    pts = crossing() + flat(2)
    assert display(pts, events=[[2.1, None]]) == pts
    for extra in (flat(1.47), flat(2, rise=0.02), flat(2, x=0.2)):
        assert display(crossing() + extra) == crossing() + extra


def test_never_hide_only_evidence_or_all_arcs():
    assert display(flat(2)) == flat(2)
    assert display(flat(1) + flat(2)) == flat(1) + flat(2)
