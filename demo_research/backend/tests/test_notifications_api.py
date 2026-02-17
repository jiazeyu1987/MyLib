def test_trend_weekly_failure_pushes_notification_and_can_query_outbox(client):
    run_resp = client.post(
        "/api/v1/trend/weekly/run",
        json={
            "topics": ["thermal"],
            "time_window": "12m",
            "allow_fallback": False,
            "simulate_failure_topics": ["thermal"],
        },
    )
    assert run_resp.status_code == 200
    body = run_resp.get_json()
    assert body["stats"]["total"] == 1

    outbox_resp = client.get(
        "/api/v1/notifications/outbox?limit=20",
        headers={"X-User-Role": "product_owner"},
    )
    assert outbox_resp.status_code == 200
    outbox = outbox_resp.get_json()
    assert outbox["count"] >= 1
    assert any(item["event_type"] in {"trend_weekly_failed", "trend_change_alert"} for item in outbox["items"])


def test_notifications_outbox_requires_ops_permission(client):
    denied = client.get("/api/v1/notifications/outbox?limit=5", headers={"X-User-Role": "unknown_role"})
    assert denied.status_code == 400
    body = denied.get_json()
    assert body["error"]["code"] == "E0001"
