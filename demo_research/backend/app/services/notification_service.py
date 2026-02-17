from __future__ import annotations

import json
import os
import smtplib
import ssl
import urllib.request
from datetime import datetime
from email.mime.text import MIMEText
from pathlib import Path


def _notification_dir() -> Path:
    path = Path(__file__).resolve().parents[2] / "data" / "notifications"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _policy_file() -> Path:
    return Path(__file__).resolve().parents[1] / "configs" / "notification_policy.json"


def _outbox_file() -> Path:
    return _notification_dir() / "notification_outbox.jsonl"


def _load_policy() -> dict:
    path = _policy_file()
    if not path.exists():
        return {
            "enabled": True,
            "channels": {
                "file_outbox": {"enabled": True},
                "webhook": {"enabled": False, "urls": []},
                "im_webhook": {"enabled": False, "urls": []},
                "email": {
                    "enabled": False,
                    "from": "",
                    "to": [],
                    "subject_prefix": "[RND-Assistant]",
                    "smtp_host": "",
                    "smtp_port": 25,
                    "smtp_starttls": False,
                    "smtp_username": "",
                    "smtp_password": "",
                },
            },
        }
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        data = {}
    if not isinstance(data, dict):
        data = {}
    return data


def _post_webhook(url: str, payload: dict, timeout_sec: int = 10) -> tuple[bool, str]:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "User-Agent": "rnd-assistant-mvp/1.0"},
    )
    ignore_ssl = str(os.getenv("NOTIFY_INSECURE_SSL", "0")).strip() in {"1", "true", "yes"}
    context = ssl._create_unverified_context() if ignore_ssl else None
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec, context=context) as resp:
            code = int(getattr(resp, "status", 200))
        return (200 <= code < 300, f"http_status={code}")
    except Exception as exc:
        return False, str(exc)


def _send_email(cfg: dict, payload: dict) -> tuple[bool, str]:
    host = str(cfg.get("smtp_host") or os.getenv("NOTIFY_SMTP_HOST") or "").strip()
    if not host:
        return False, "missing smtp_host"
    port = int(cfg.get("smtp_port") or os.getenv("NOTIFY_SMTP_PORT") or 25)
    from_addr = str(cfg.get("from") or os.getenv("NOTIFY_EMAIL_FROM") or "").strip()
    to_addrs = list(cfg.get("to") or [])
    if not to_addrs:
        env_to = str(os.getenv("NOTIFY_EMAIL_TO") or "").strip()
        to_addrs = [item.strip() for item in env_to.split(",") if item.strip()]
    if not from_addr or not to_addrs:
        return False, "missing email sender/receiver"

    prefix = str(cfg.get("subject_prefix") or "[RND-Assistant]").strip()
    subject = f"{prefix} {payload.get('title')}".strip()
    body = json.dumps(payload, ensure_ascii=False, indent=2)
    msg = MIMEText(body, _charset="utf-8")
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = ",".join(to_addrs)

    starttls = bool(cfg.get("smtp_starttls", False))
    username = str(cfg.get("smtp_username") or os.getenv("NOTIFY_SMTP_USERNAME") or "").strip()
    password = str(cfg.get("smtp_password") or os.getenv("NOTIFY_SMTP_PASSWORD") or "").strip()
    try:
        with smtplib.SMTP(host=host, port=port, timeout=10) as smtp:
            if starttls:
                smtp.starttls()
            if username:
                smtp.login(username, password)
            smtp.sendmail(from_addr, to_addrs, msg.as_string())
        return True, f"smtp://{host}:{port}"
    except Exception as exc:
        return False, str(exc)


def send_notification(
    *,
    event_type: str,
    title: str,
    severity: str = "info",
    payload: dict | None = None,
) -> dict:
    policy = _load_policy()
    enabled = bool(policy.get("enabled", True))
    item = {
        "event_type": str(event_type or "unknown"),
        "title": str(title or "notification"),
        "severity": str(severity or "info"),
        "payload": payload or {},
        "created_at": datetime.now().isoformat(timespec="seconds") + "Z",
    }
    deliveries: list[dict] = []
    if not enabled:
        item["status"] = "disabled"
        return {"status": "disabled", "item": item, "deliveries": deliveries}

    channels = policy.get("channels") or {}
    if bool((channels.get("file_outbox") or {}).get("enabled", True)):
        outbox = _outbox_file()
        with outbox.open("a", encoding="utf-8") as f:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")
        deliveries.append({"channel": "file_outbox", "status": "success"})

    webhook_cfg = channels.get("webhook") or {}
    if bool(webhook_cfg.get("enabled", False)):
        for url in list(webhook_cfg.get("urls") or []):
            ok, detail = _post_webhook(str(url), item)
            deliveries.append(
                {
                    "channel": "webhook",
                    "target": str(url),
                    "status": "success" if ok else "failed",
                    "detail": detail,
                }
            )

    im_cfg = channels.get("im_webhook") or {}
    if bool(im_cfg.get("enabled", False)):
        for url in list(im_cfg.get("urls") or []):
            im_payload = {
                "msg_type": "text",
                "content": {
                    "text": f"[{item['severity']}] {item['title']}\n{json.dumps(item.get('payload') or {}, ensure_ascii=False)}"
                },
                "event_type": item["event_type"],
            }
            ok, detail = _post_webhook(str(url), im_payload)
            deliveries.append(
                {
                    "channel": "im_webhook",
                    "target": str(url),
                    "status": "success" if ok else "failed",
                    "detail": detail,
                }
            )

    email_cfg = channels.get("email") or {}
    if bool(email_cfg.get("enabled", False)):
        ok, detail = _send_email(email_cfg, item)
        deliveries.append(
            {
                "channel": "email",
                "status": "success" if ok else "failed",
                "detail": detail,
            }
        )

    status = "success"
    if deliveries and all(d.get("status") == "failed" for d in deliveries):
        status = "failed"
    item["status"] = status
    return {"status": status, "item": item, "deliveries": deliveries}


def list_notification_outbox(limit: int = 100) -> list[dict]:
    outbox = _outbox_file()
    if not outbox.exists():
        return []
    rows = outbox.read_text(encoding="utf-8").splitlines()
    items = []
    for line in rows[-max(1, min(limit, 1000)) :]:
        line = line.strip()
        if not line:
            continue
        try:
            items.append(json.loads(line))
        except Exception:
            continue
    items.reverse()
    return items
