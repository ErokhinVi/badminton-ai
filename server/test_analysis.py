from server.analysis import impact_events, regions, split_play, summarize


def test_long_gaps_are_not_trajectories():
    pts = [[t, 0.5, 0.2, 0.99] for t in (0, 1, 2, 4)]
    assert impact_events(pts, [], []) == []
    assert split_play(pts, [], 7) == []
    assert split_play([], [], 3600) == []


def test_summary_ignores_unlabelled_points():
    report = {
        "rallies": [
            {"start": i, "end": i + 1, "game": 1, "win": w, "serve": None, "mine": None, "hits": None}
            for i, w in enumerate([True, None, False])
        ]
    }
    assert summarize(report)["labelled"] == 2
    assert summarize(report)["won"] == 1
    assert summarize(report)["avg"] is None
    assert summarize({"rallies": []})["scores"] == []


def test_zones_only_count_observed_feet_in_windows():
    track = [
        [1.1, 0, 0.2, 0.3, 0.2, 0.1, 0.9],
        [1.2, 0, 0.3, 0.4, None, None, 0.99],
        [2, 0, 0.2, 0.3, 0.3, 0.6, 0.9],
    ]
    data = regions(track, [{"start": 1, "end": 2}], 0, None)
    assert sum(data["visits"]) == 1
    assert data["visits"][0] == 1
    assert data["ends"] == [None]


def test_two_shuttle_rallies():
    pts = [[start + t / 30, 0.2 + t / 200, 0.5, 0.95] for start in [1, 11] for t in range(90)]
    spans = split_play(pts, [], 15)
    assert len(spans) == 2
    assert spans[0][1] < spans[1][0]


def test_endpoint_requires_flight_and_single_close_wrist():
    flight = [[i / 30, 0.2 + i * 0.02, 0.44, 0.99] for i in range(10)]
    assert impact_events(flight, [], [], [[0, 3, 0.19, 0.45]]) == [[0, 3]]
    assert impact_events(flight, [], [], [[0, 3, 0.19, 0.45], [0, 2, 0.2, 0.46]]) == []
    assert impact_events(flight, [], [0]) == []
    assert impact_events(flight, [[0, 3, 0.2, 0.39, None, None, 0.99]], [], [[0, 3, 0.19, 0.45]]) == []


def test_formation_requires_two_positions_in_same_half_at_same_time():
    track = [
        [1, 0, 0.2, 0.3, 0.2, 0.1, 0.9],
        [1, 1, 0.4, 0.7, 0.5, 0.9, 0.95],
        [1.1, 0, 0.2, 0.3, 0.12, 0.8, 0.9],
        [1.1, 1, 0.4, 0.7, 0.9, 0.85, 0.95],
        [1.2, 0, 0.2, 0.3, 0.61, 0.8, 0.9],
    ]
    data = regions(track, [{"start": 0, "end": 2}], 0, 1)
    assert (data["front"], data["side"]) == (0, 1)


def test_one_timestamp_cannot_score_twice_across_two_adjacent_windows():
    track = [[1, 0, 0.2, 0.3, 1, 1, 0.9]]
    data = regions(track, [{"start": 0, "end": 1}, {"start": 1, "end": 1.5}], 0, None)
    assert data["ends"] == [None, 11]
    assert sum(data["visits"]) == 1


def test_walking_between_flights_does_not_merge_points():
    # Simulate several people crossing the court during a 20-second pause.
    walk = [[n / 8, i, 0.2, 0.3, abs((n % 64) / 32 - 1), 0.2, 0.95] for n in range(240) for i in [0, 1, 2, 3]]
    assert split_play([], walk, 30) == []
    shuttle = [[start + n / 30, 0.25 + n / 300, 0.44, 0.91] for start in [2, 24] for n in range(45)]
    spans = split_play(shuttle, walk, 30)
    assert len(spans) == 2
    assert spans[0][1] < 6 and spans[1][0] > 20


def test_short_return_toss_does_not_extend_window():
    pts = [[start + t / 30, 0.2 + t / 200, 0.5, 0.95] for start in [1, 2, 6] for t in range(21)]
    spans = split_play(pts, [], 8)
    assert len(spans) == 1
    assert spans[0][1] < 4


def _flight(start, steps):
    return [[start + n / 30, 0.2 + n / 200, 0.5, 0.95] for n in range(steps + 1)]


def _running_pair():
    return [
        [2.4 + n * 0.4, player, 0.4, 0.6, 0.3, 0.1 + n * 0.06, 0.94] for n in range(11) for player in [0, 1]
    ]


def test_two_wrist_candidates_on_a_toss_are_not_a_second_rally():
    rally = _flight(1, 60)
    toss = _flight(7.5, 24)
    endpoints = [[7.5, 0], [8.3, 2]]
    assert split_play(rally + toss, [], 10, endpoints) == split_play(rally, [], 10)
    assert len(split_play(toss, [], 10, endpoints)) == 1


def test_unsupported_fragment_after_a_pause_does_not_extend_the_rally():
    rally = _flight(1, 60)
    assert split_play(rally + _flight(4.7, 9), [], 8) == split_play(rally, [], 8)
    assert split_play(_flight(4.7, 9), [], 8, [[4.7, 1]]) == []


def test_long_occlusion_needs_both_footwork_and_a_contact():
    points = _flight(1, 60) + _flight(5.8, 60)
    events = [[3, 0]]
    pair = _running_pair()
    assert len(split_play(points, [], 10, events)) == 2
    assert len(split_play(points, pair, 10)) == 2
    spans = split_play(points, pair, 10, events)
    assert len(spans) == 1
    assert spans[0][0] <= 1 and spans[0][1] >= 7.8
    assert not any(3 < point[0] < 5.8 for point in points)
    assert events == [[3, 0]]


def test_active_padding_stays_inside_video_and_preserves_both_flights():
    points = _flight(0, 90) + _flight(5.4, 60)
    first, second = split_play(points, _running_pair(), 7.5)
    assert first[0] == 0
    assert 3 <= first[1] <= second[0] <= 5.4
    assert second[1] == 7.5


def test_anonymous_observations_only_help_find_play(monkeypatch):
    from pathlib import Path

    from server import analysis, players, shuttle

    named = [1.0, 0, 0.35, 0.63, 0.22, 0.2, 0.99]
    unknown = [0.8, -9, 0.65, 0.71, 0.35, 0.9, 0.97]

    def track(*args, support, **kwargs):
        support.append(unknown)
        return [named]

    def find(*args, players, **kwargs):
        assert players == [unknown, named]
        return []

    def split(points, observations, *args, **kwargs):
        assert observations == [unknown, named]
        return [(0, 2)]

    def impacts(points, observations, *args, **kwargs):
        assert observations == [named]
        return []

    monkeypatch.setattr(players, "track", track)
    monkeypatch.setattr(shuttle, "track", find)
    monkeypatch.setattr(analysis, "split_play", split)
    monkeypatch.setattr(analysis, "impact_events", impacts)
    monkeypatch.setattr(analysis, "refine_contacts", impacts)
    monkeypatch.setattr(analysis, "peaks", lambda path: [])
    source = str(Path(__file__).parents[1] / "web/public/doubles.mp4")
    result = analysis.analyze(
        source, {"players": [[0.4, 0.2], [0.6, 0.7]], "at": 0, "corners": [], "me": 0}, lambda *args: None
    )
    assert result["players"] == [named]
    assert sum(result["summary"]["visits"]) == 1
    assert result["events"] == []


def test_video_without_sound_has_no_audio_controls(monkeypatch, tmp_path):
    import wave
    from pathlib import Path

    from server import analysis, shuttle

    source = str(Path(__file__).parents[1] / "web/public/doubles.mp4")
    monkeypatch.setattr(shuttle, "track", lambda *a, **k: [])
    report = analysis.analyze(source, {"players": [], "corners": [], "me": None}, lambda *a: None)
    assert report["silent"] is True

    # A quiet audio stream is still playable and may have no contact peaks.
    wav = tmp_path / "quiet.wav"
    with wave.open(str(wav), "wb") as stream:
        stream.setparams((1, 2, 8000, 0, "NONE", "NONE"))
        stream.writeframes(bytes(16000))
    assert analysis.peaks(str(wav)) == []
