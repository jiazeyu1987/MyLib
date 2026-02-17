from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.time_utils import utc_iso


def main() -> int:
    parser = argparse.ArgumentParser(description="Run observability integration smoke checks.")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    app = create_app()
    with app.test_client() as client:
        # Generate traffic
        client.post("/api/v1/query", json={"query_text": "observability smoke"}, headers={"X-User-Role": "intel_analyst"})
        client.post(
            "/api/v1/trend",
            json={"topic": "thermal", "time_window": "12m"},
            headers={"X-User-Role": "intel_analyst"},
        )

        prom_resp = client.get("/api/v1/metrics/prometheus", headers={"X-User-Role": "product_owner"})
        obs_resp = client.get("/api/v1/metrics/observability/summary?days=30", headers={"X-User-Role": "product_owner"})
        notify_resp = client.post(
            "/api/v1/notifications/test",
            json={"event_type": "observability_smoke", "title": "obs smoke", "severity": "info", "payload": {"scope": "integration"}},
            headers={"X-User-Role": "product_owner"},
        )
        outbox_resp = client.get("/api/v1/notifications/outbox?limit=5", headers={"X-User-Role": "product_owner"})

    prom_text = prom_resp.get_data(as_text=True) if prom_resp.status_code == 200 else ""
    outbox_count = int((outbox_resp.get_json() or {}).get("count") or 0) if outbox_resp.status_code == 200 else 0
    checks = {
        "prometheus_endpoint_ok": prom_resp.status_code == 200,
        "prometheus_metrics_present": "rnd_api_request_total" in prom_text and "rnd_api_request_latency_seconds" in prom_text,
        "observability_summary_ok": obs_resp.status_code == 200,
        "notification_test_ok": notify_resp.status_code == 200,
        "notification_outbox_ok": outbox_resp.status_code == 200 and outbox_count >= 1,
    }
    status = "pass" if all(checks.values()) else "fail"
    payload = {
        "generated_at": utc_iso(),
        "status": status,
        "checks": checks,
        "details": {
            "prometheus_status": prom_resp.status_code,
            "observability_status": obs_resp.status_code,
            "notification_status": notify_resp.status_code,
            "outbox_status": outbox_resp.status_code,
            "outbox_count": outbox_count,
        },
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        out = Path(args.output).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text + "\n", encoding="utf-8")
    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

