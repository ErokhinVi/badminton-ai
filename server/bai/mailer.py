"""Письмо с кодом входа через SMTP."""
from __future__ import annotations

import smtplib
from email.message import EmailMessage

from .config import Settings


def code_message(settings: Settings, email: str, code: str) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = f"Код для входа: {code}"
    msg["From"] = settings.smtp_from or "Badminton AI"
    msg["To"] = email
    minutes = settings.code_ttl_s // 60
    lines = [
        f"Ваш код для входа в Badminton AI: {code}",
        "",
        f"Он действует {minutes} минут.",
        "Если вы не просили код, просто удалите это письмо.",
    ]
    if settings.public_url:
        lines += ["", settings.public_url]
    msg.set_content("\n".join(lines))
    return msg


def send_code(settings: Settings, email: str, code: str) -> None:
    msg = code_message(settings, email, code)
    host, port = settings.smtp_host, settings.smtp_port
    assert host
    if port == 465:
        smtp_cls = smtplib.SMTP_SSL
    else:
        smtp_cls = smtplib.SMTP
    with smtp_cls(host, port, timeout=20) as s:
        if smtp_cls is smtplib.SMTP:
            s.ehlo()
            if s.has_extn("starttls"):
                s.starttls()
                s.ehlo()
        if settings.smtp_user:
            s.login(settings.smtp_user, settings.smtp_password or "")
        s.send_message(msg)
