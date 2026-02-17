from __future__ import annotations

from app.services import notification_service


def test_notification_supports_im_and_email_channels(monkeypatch):
    monkeypatch.setattr(
        notification_service,
        "_load_policy",
        lambda: {
            "enabled": True,
            "channels": {
                "file_outbox": {"enabled": False},
                "webhook": {"enabled": False, "urls": []},
                "im_webhook": {"enabled": True, "urls": ["https://im.example.com/webhook"]},
                "email": {
                    "enabled": True,
                    "from": "noreply@example.com",
                    "to": ["owner@example.com"],
                    "subject_prefix": "[TEST]",
                    "smtp_host": "smtp.example.com",
                    "smtp_port": 25,
                    "smtp_starttls": False,
                    "smtp_username": "",
                    "smtp_password": "",
                },
            },
        },
    )
    monkeypatch.setattr(notification_service, "_post_webhook", lambda url, payload, timeout_sec=10: (True, "ok"))
    monkeypatch.setattr(notification_service, "_send_email", lambda cfg, payload: (True, "smtp-ok"))

    result = notification_service.send_notification(
        event_type="trend_change_alert",
        title="test alert",
        severity="high",
        payload={"run_id": "trend-weekly-test"},
    )
    assert result["status"] == "success"
    channels = [item.get("channel") for item in result["deliveries"]]
    assert "im_webhook" in channels
    assert "email" in channels
