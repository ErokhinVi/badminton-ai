"""Offline tests. All transports are mocked even when environment variables are set."""

import re
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import pytest
from fastapi.testclient import TestClient

from server import passwordless as pw
from server.app import app

EMAIL = "player@unit.invalid"
CLIENT_ID = "offline-client"
CODE = "/api/auth/code"
VERIFY = "/api/auth/verify"
GOOGLE = "/api/auth/google"
OPTIONS = "/api/auth/options"
TOKEN = {"credential": "offline-test-token"}


@pytest.fixture
def local(monkeypatch, tmp_path):
    settings = {
        "SMTP_HOST": "smtp.unit.invalid",
        "SMTP_PORT": "465",
        "SMTP_USER": "offline",
        "SMTP_PASSWORD": "fake",
        "SMTP_FROM": "login@unit.invalid",
        "CODE_SECRET": "k" * 32,
        "GOOGLE_CLIENT_ID": CLIENT_ID,
    }
    for key, value in settings.items():
        monkeypatch.setenv("BADMINTON_" + key, value)
    clock = [1_000_000]
    monkeypatch.setattr(pw, "time", lambda: clock[0])
    ssl, smtp = MagicMock(), MagicMock()
    monkeypatch.setattr(pw.smtplib, "SMTP_SSL", ssl)
    monkeypatch.setattr(pw.smtplib, "SMTP", smtp)
    verify = Mock(
        return_value={"aud": CLIENT_ID, "sub": "local-subject", "email_verified": True, "email": EMAIL}
    )
    monkeypatch.setattr(pw.id_token, "verify_oauth2_token", verify)
    monkeypatch.setenv("BADMINTON_DATA_DIR", str(tmp_path))
    with TestClient(app) as client:
        yield SimpleNamespace(
            client=client,
            db=app.state.store,
            clock=clock,
            verify=verify,
            ssl=ssl.return_value.__enter__.return_value,
            smtp=smtp.return_value.__enter__.return_value,
        )


def issue(local, email=EMAIL):
    response = local.client.post(CODE, json={"email": email})
    assert response.json() == {"ok": True}
    message = local.ssl.send_message.call_args.args[0]
    assert message["Subject"] == "Код для входа в «Поток»"
    code = message.get_content().splitlines()[0]
    assert re.fullmatch(r"[0-9]{6}", code)
    assert code not in response.text
    return {"email": email, "code": code}


def test_hidden_without_configuration(local, monkeypatch):
    monkeypatch.delenv("BADMINTON_GOOGLE_CLIENT_ID")
    monkeypatch.setenv("BADMINTON_CODE_SECRET", "short")
    c = local.client
    assert c.get(OPTIONS).json() == {"emailCode": False, "googleClientId": None}
    for url, data in [
        (CODE, {"email": EMAIL}),
        (VERIFY, {"email": EMAIL, "code": "000000"}),
        (GOOGLE, TOKEN),
    ]:
        assert c.post(url, json=data).status_code == 404
    local.ssl.send_message.assert_not_called()
    local.verify.assert_not_called()


def test_rejects_foreign_origin_and_invalid_input_without_echo(local):
    result = local.client.post(GOOGLE, json=TOKEN, headers={"Origin": "https://foreign.invalid"})
    assert result.status_code == 403
    local.verify.assert_not_called()
    result = local.client.post(CODE, json={"email": "a@unit.invalid,b@unit.invalid"})
    assert result.status_code == 422
    local.ssl.send_message.assert_not_called()
    result = local.client.post(VERIFY, json={"email": EMAIL, "code": "9876543"})
    assert result.status_code == 422 and "9876543" not in result.text


def test_single_use_profile_and_password_is_disabled(local, monkeypatch, caplog):
    monkeypatch.setattr(pw.secrets, "randbelow", lambda _: 123)
    c = local.client
    assert c.get(OPTIONS).json() == {"emailCode": True, "googleClientId": CLIENT_ID}
    body = issue(local, EMAIL.upper())
    assert body["code"] == "000123"
    with local.db.connect() as db:
        row = db.execute("SELECT * FROM login_code").fetchone()
        assert len(row["mac"]) == 32 and row["remaining"] == 5
    profile = c.post(VERIFY, json=body)
    assert profile.status_code == 200 and profile.json()["email"] == EMAIL
    assert "HttpOnly" in profile.headers["set-cookie"]
    assert c.get("/api/me").json() == profile.json()
    c.patch("/api/me", json={"name": "Ира"})
    c.post("/api/logout")
    assert c.post(VERIFY, json=body).status_code == 401
    assert c.post("/api/login", json={"email": EMAIL, "password": "unusable!"}).status_code == 401
    local.clock[0] += 60
    assert c.post(VERIFY, json=issue(local)).json()["name"] == "Ира"
    assert body["code"] not in caplog.text


def test_resend_expiry_attempts_and_send_quota(local, monkeypatch):
    c = local.client
    monkeypatch.setattr(pw.secrets, "randbelow", Mock(side_effect=range(100, 110)))
    old = issue(local)
    assert c.post(CODE, json={"email": EMAIL.upper()}).status_code == 429
    local.clock[0] += 60
    new = issue(local)
    for _ in range(pw.ATTEMPTS):
        assert c.post(VERIFY, json=old).status_code == 401
    assert c.post(VERIFY, json=new).status_code == 401
    local.clock[0] += 60
    expired = issue(local)
    local.clock[0] += pw.LIFETIME
    assert c.post(VERIFY, json=expired).status_code == 401
    issue(local)
    local.clock[0] += 60
    issue(local)
    local.clock[0] += 60
    assert c.post(CODE, json={"email": EMAIL}).status_code == 429
    assert local.ssl.send_message.call_count == 5
    assert c.get("/api/me").status_code == 401


def test_simultaneous_verifications_consume_once(local):
    body = issue(local)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: local.client.post(VERIFY, json=body).status_code, range(2)))
    assert sorted(results) == [200, 401]


def test_ip_quotas_span_different_mailboxes(local, monkeypatch):
    deliver = Mock()
    monkeypatch.setattr(pw, "_deliver", deliver)
    for i in range(20):
        assert local.client.post(CODE, json={"email": f"p{i}@unit.invalid"}).is_success
    assert local.client.post(CODE, json={"email": EMAIL}).status_code == 429
    assert deliver.call_count == 20
    for i in range(30):
        body = {"email": f"n{i}@unit.invalid", "code": "000000"}
        assert local.client.post(VERIFY, json=body).status_code == 401
    assert local.client.post(VERIFY, json={"email": EMAIL, "code": "000000"}).status_code == 429


def test_delivery_failure_exposes_no_code(local, monkeypatch, caplog):
    monkeypatch.setenv("BADMINTON_SMTP_PORT", "587")
    monkeypatch.setattr(pw.secrets, "randbelow", lambda _: 901234)
    local.smtp.send_message.side_effect = OSError("901234")
    response = local.client.post(CODE, json={"email": EMAIL})
    local.smtp.starttls.assert_called_once()
    assert response.status_code == 503
    assert "901234" not in response.text + caplog.text
    assert local.client.post(VERIFY, json={"email": EMAIL, "code": "901234"}).status_code == 401


def test_password_account_cannot_be_taken_over(local):
    c = local.client
    account = {"email": EMAIL, "password": "local-test-only"}
    assert c.post("/api/register", json=account).status_code == 200
    c.post("/api/logout")
    body = issue(local)
    assert c.post(VERIFY, json=body).status_code == 409
    assert c.post(VERIFY, json=body).status_code == 401
    assert c.post(GOOGLE, json=TOKEN).status_code == 409
    assert c.get("/api/me").status_code == 401
    assert c.post("/api/login", json=account).status_code == 200


def test_google_uses_verified_audience_and_subject(local):
    c = local.client
    original = c.post(GOOGLE, json=TOKEN)
    assert original.status_code == 200
    assert local.verify.call_args.kwargs["audience"] == CLIENT_ID
    c.post("/api/logout")
    claims = local.verify.return_value
    for field, value in [
        ("aud", "different"),
        ("email_verified", False),
        ("email_verified", "true"),
        ("sub", ""),
    ]:
        local.verify.return_value = {**claims, field: value}
        assert c.post(GOOGLE, json=TOKEN).status_code == 401
    local.verify.return_value = {**claims, "sub": "someone-else"}
    assert c.post(GOOGLE, json=TOKEN).status_code == 409
    assert c.post(VERIFY, json=issue(local)).status_code == 409
    assert c.get("/api/me").status_code == 401
    local.verify.return_value = {**claims, "email": "new@unit.invalid"}
    assert c.post(GOOGLE, json=TOKEN).json() == original.json()
    assert c.delete("/api/me").status_code == 200
    with local.db.connect() as db:
        assert db.execute("SELECT count(*) FROM login_identity").fetchone()[0] == 0


def test_google_failures_are_rate_limited(local, caplog):
    local.verify.side_effect = ValueError(TOKEN["credential"])
    for _ in range(30):
        response = local.client.post(GOOGLE, json=TOKEN)
        assert response.status_code == 401
        assert TOKEN["credential"] not in response.text + caplog.text
    assert local.client.post(GOOGLE, json=TOKEN).status_code == 429
    assert local.verify.call_count == 30
