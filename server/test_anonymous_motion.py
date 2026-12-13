def test_raw_motion_is_exclusive_to_flight_and_rally_detection(monkeypatch):
    from types import SimpleNamespace

    from server import analysis, players, shuttle

    named = [0.2, 1, 0.3, 0.6, 0.4, 0.3, 0.9]
    anonymous = [0.1, -1, 0.4, 0.6, 0.4, 0.3, 0.9]
    movement = [[0.2, -2, *named[2:]], [0.3, -2, 0.4, 0.7, 0.4, 0.7, 0.9]]
    checked = []

    def track(*args, support, motion, **kwargs):
        support.append(anonymous)
        motion.extend(movement)
        return [named]

    def flights(*args, players, **kwargs):
        assert players == [anonymous, *movement]
        checked.append("flights")
        return []

    def split(points, observations, *args):
        assert observations == [anonymous, *movement]
        checked.append("split")
        return [(0, 1)]

    def contacts(points, observations, *args):
        assert observations == [named]
        checked.append("contacts")
        return []

    video = SimpleNamespace(get=lambda prop: 1, release=lambda: None)
    monkeypatch.setattr(analysis.cv2, "VideoCapture", lambda path: video)
    monkeypatch.setattr(players, "track", track)
    monkeypatch.setattr(shuttle, "track", flights)
    monkeypatch.setattr(analysis, "split_play", split)
    for fn in ("impact_events", "refine_contacts", "confirm_returns"):
        monkeypatch.setattr(analysis, fn, contacts)
    monkeypatch.setattr(analysis, "peaks", lambda path: [])
    config = {"players": [[0.4, 0.2], [0.6, 0.7]], "at": 0, "corners": [], "me": 1}
    result = analysis.analyze("", config, lambda *args: None)
    assert checked == ["flights", "contacts", "split", "contacts", "contacts"]
    assert result["players"] == [named]
    assert sum(result["summary"]["visits"]) == 1
