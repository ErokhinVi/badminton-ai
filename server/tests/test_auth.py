"""Вход по почте и коду, сессии, ограничения попыток."""
from __future__ import annotations

import re
import sqlite3
import time

from fastapi.testclient import TestClient

from api_helpers import login, make_settings


def test_request_code_without_smtp_returns_dev_code(api):
    r = api.post("/api/auth/request-code", json={"email": "  Anna@Example.com "})
    assert r.status_code == 200
    assert re.fullmatch(r"\d{6}", r.json()["dev_code"])


def test_verify_sets_httponly_lax_cookie_and_me_works(api):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    r = api.post("/api/auth/verify", json={"email": "ANNA@example.com", "code": code})
    assert r.status_code == 200
    user = r.json()
    assert user["email"] == "anna@example.com"
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    me = api.get("/api/me")
    assert me.status_code == 200
    assert me.json() == {"id": user["id"], "email": "anna@example.com", "name": None}


def test_me_requires_login(api):
    r = api.get("/api/me")
    assert r.status_code == 401
    assert r.json()["detail"]


def test_same_email_gets_same_user(api):
    first = login(api, "anna@example.com")
    api.post("/api/auth/logout")
    second = login(api, "anna@example.com")
    assert first["id"] == second["id"]


def test_logout_ends_session(api):
    login(api)
    assert api.post("/api/auth/logout").status_code == 200
    assert api.get("/api/me").status_code == 401


def test_old_session_cookie_stops_working_after_logout(api_app):
    with TestClient(api_app) as c:
        login(c)
        token = c.cookies.get("bai_session")
        c.post("/api/auth/logout")
        other = TestClient(api_app)
        other.cookies.set("bai_session", token)
        assert other.get("/api/me").status_code == 401


def test_patch_me_sets_name(api):
    login(api)
    r = api.patch("/api/me", json={"name": "Аня"})
    assert r.status_code == 200
    assert api.get("/api/me").json()["name"] == "Аня"


def test_code_is_single_use(api):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    assert api.post("/api/auth/verify", json={"email": "anna@example.com", "code": code}).status_code == 200
    r = api.post("/api/auth/verify", json={"email": "anna@example.com", "code": code})
    assert r.status_code == 400


def test_wrong_code_rejected(api):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    wrong = f"{(int(code) + 1) % 1000000:06d}"
    r = api.post("/api/auth/verify", json={"email": "anna@example.com", "code": wrong})
    assert r.status_code == 400
    assert api.get("/api/me").status_code == 401


def test_five_wrong_attempts_burn_the_code(api):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    wrong = f"{(int(code) + 1) % 1000000:06d}"
    for _ in range(5):
        assert api.post("/api/auth/verify", json={"email": "anna@example.com", "code": wrong}).status_code == 400
    r = api.post("/api/auth/verify", json={"email": "anna@example.com", "code": code})
    assert r.status_code == 429
    assert api.get("/api/me").status_code == 401


def test_new_code_resets_attempts(api):
    api.post("/api/auth/request-code", json={"email": "anna@example.com"})
    for _ in range(5):
        api.post("/api/auth/verify", json={"email": "anna@example.com", "code": "000000"})
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    assert api.post("/api/auth/verify", json={"email": "anna@example.com", "code": code}).status_code == 200


def test_expired_code_rejected(api, app_settings):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    con = sqlite3.connect(app_settings.db_path)
    con.execute("UPDATE login_codes SET expires_at = ?", (time.time() - 1,))
    con.commit()
    con.close()
    r = api.post("/api/auth/verify", json={"email": "anna@example.com", "code": code})
    assert r.status_code == 400


def test_code_is_stored_hashed(api, app_settings):
    code = api.post("/api/auth/request-code", json={"email": "anna@example.com"}).json()["dev_code"]
    con = sqlite3.connect(app_settings.db_path)
    stored = con.execute("SELECT code_hash FROM login_codes").fetchone()[0]
    con.close()
    assert code not in stored


def test_too_many_code_requests_per_email(api):
    for _ in range(5):
        assert api.post("/api/auth/request-code", json={"email": "anna@example.com"}).status_code == 200
    r = api.post("/api/auth/request-code", json={"email": "anna@example.com"})
    assert r.status_code == 429
    assert "dev_code" not in r.json()


def test_bad_email_rejected_with_human_message(api):
    r = api.post("/api/auth/request-code", json={"email": "not-an-email"})
    assert r.status_code == 422
    assert r.json()["detail"][0]["msg"] == "Проверьте адрес почты"


def test_no_smtp_outside_dev_does_not_leak_code(tmp_path):
    from bai.api import create_app

    s = make_settings(tmp_path, BAI_DEV="0")
    with TestClient(create_app(s, start_worker=False)) as c:
        r = c.post("/api/auth/request-code", json={"email": "anna@example.com"})
    assert r.status_code == 503
    assert "dev_code" not in r.json()


def test_code_sent_by_smtp_when_configured(tmp_path, monkeypatch):
    import smtplib

    from bai.api import create_app

    sent: list[tuple[str, str]] = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=None):
            self.host, self.port = host, port

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def ehlo(self):
            pass

        def has_extn(self, name):
            return False

        def login(self, user, password):
            pass

        def send_message(self, msg):
            sent.append((msg["To"], msg.get_content()))

    monkeypatch.setattr(smtplib, "SMTP", FakeSMTP)
    s = make_settings(tmp_path, BAI_SMTP_HOST="smtp.example.com", BAI_SMTP_PORT="587", BAI_SMTP_FROM="bai@example.com")
    with TestClient(create_app(s, start_worker=False)) as c:
        r = c.post("/api/auth/request-code", json={"email": "anna@example.com"})
        assert r.status_code == 200
        assert "dev_code" not in r.json()
        assert len(sent) == 1 and sent[0][0] == "anna@example.com"
        code = re.search(r"\b(\d{6})\b", sent[0][1]).group(1)
        assert c.post("/api/auth/verify", json={"email": "anna@example.com", "code": code}).status_code == 200


def test_cors_allows_dev_frontend_with_credentials(api):
    r = api.options(
        "/api/me",
        headers={"Origin": "http://localhost:3000", "Access-Control-Request-Method": "GET"},
    )
    assert r.headers.get("access-control-allow-origin") == "http://localhost:3000"
    assert r.headers.get("access-control-allow-credentials") == "true"


def test_no_cors_outside_dev(tmp_path):
    from bai.api import create_app

    s = make_settings(tmp_path, BAI_DEV="0")
    with TestClient(create_app(s, start_worker=False)) as c:
        r = c.get("/api/matches", headers={"Origin": "http://localhost:3000"})
    assert "access-control-allow-origin" not in r.headers
