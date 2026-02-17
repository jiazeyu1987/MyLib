from datetime import datetime, timedelta, timezone


def test_trend_returns_snapshot_metadata(client):
    resp = client.post("/api/v1/trend", json={"topic": "thermal", "time_window": "12m"})
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["snapshot_mode"] == "live"
    assert "snapshot_generated_at" in body
    assert "weekly_summary" in body
    assert body["weekly_summary"]["topic"] == "thermal"


def test_trend_fallback_uses_latest_snapshot(client):
    warmup = client.post("/api/v1/trend", json={"topic": "thermal", "time_window": "12m"})
    assert warmup.status_code == 200

    fallback = client.post(
        "/api/v1/trend",
        json={
            "topic": "thermal",
            "time_window": "12m",
            "simulate_failure": True,
            "allow_fallback": True,
        },
    )
    assert fallback.status_code == 200
    body = fallback.get_json()
    assert body["snapshot_mode"] == "fallback"
    assert "simulated trend data refresh failure" in (body.get("fallback_reason") or "")


def test_trend_weekly_run_and_snapshot_list(client):
    run_resp = client.post(
        "/api/v1/trend/weekly/run",
        json={"topics": ["thermal", "battery"], "time_window": "12m"},
    )
    assert run_resp.status_code == 200
    run_body = run_resp.get_json()
    assert "run_id" in run_body
    assert run_body["stats"]["total"] == 2
    assert len(run_body["items"]) == 2

    snapshots_resp = client.get("/api/v1/trend/weekly/snapshots?topic=thermal&limit=5")
    assert snapshots_resp.status_code == 200
    snapshots_body = snapshots_resp.get_json()
    assert snapshots_body["count"] >= 1
    assert snapshots_body["items"][0]["topic"] == "thermal"


def test_trend_alert_sla_within_24h(client):
    event_time = (
        (datetime.now(timezone.utc) - timedelta(hours=2))
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )
    run_resp = client.post(
        "/api/v1/trend/weekly/run",
        json={
            "topics": ["thermal"],
            "time_window": "12m",
            "simulate_change_topics": ["thermal"],
            "event_occurred_at": event_time,
        },
    )
    assert run_resp.status_code == 200
    body = run_resp.get_json()
    assert body["alert_sla"]["alerts_total"] >= 1
    assert body["alert_sla"]["alerts_overdue"] == 0
    assert body["alert_sla"]["within_24h_rate"] >= 1.0
