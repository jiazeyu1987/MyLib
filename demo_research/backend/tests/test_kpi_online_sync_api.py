from __future__ import annotations

import json
from pathlib import Path


def _write_source_payload(path: Path, items: list[dict], next_cursor: str | None = None) -> str:
    payload = {"items": items}
    if next_cursor:
        payload["next_cursor"] = next_cursor
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return path.resolve().as_uri()


def test_kpi_online_sync_route(client, tmp_path: Path, monkeypatch):
    task_url = _write_source_payload(
        tmp_path / "task.json",
        [
            {"kpi_id": "K1", "value": 5.4, "sample_size": 12},
            {"kpi_id": "K2", "value": 1.7, "sample_size": 11},
        ],
        next_cursor="task-cursor-1",
    )
    review_url = _write_source_payload(
        tmp_path / "review.json",
        [
            {"kpi_id": "K3", "value": 0.71, "sample_size": 26},
            {"kpi_id": "K5", "value": 0.97, "sample_size": 130},
            {"kpi_id": "K6", "value": 8.5, "sample_size": 18},
            {"kpi_id": "K7", "value": 0.66, "sample_size": 14},
        ],
    )
    project_url = _write_source_payload(
        tmp_path / "project.json",
        [{"kpi_id": "K4", "value": 0.21, "sample_size": 13}],
    )
    monkeypatch.setenv("KPI_TASK_SYSTEM_URL", task_url)
    monkeypatch.setenv("KPI_REVIEW_SYSTEM_URL", review_url)
    monkeypatch.setenv("KPI_PROJECT_SYSTEM_URL", project_url)

    resp = client.post(
        "/api/v1/metrics/kpi/sync",
        json={"strict": True, "sources": ["task_system", "review_system", "project_system"]},
    )
    assert resp.status_code == 200
    report = resp.get_json()["report"]
    assert report["status"] in {"success", "partial"}
    assert report["sources_total"] == 3
    assert report["imported_total"] >= 7

    coverage_resp = client.get("/api/v1/metrics/kpi/source-coverage?days=365")
    assert coverage_resp.status_code == 200
    summary = coverage_resp.get_json()["summary"]
    assert summary["real_source_ratio"] >= 1.0


def test_kpi_online_sync_retry_with_transient_failure(client, monkeypatch):
    payload = {"items": [{"kpi_id": "K1", "value": 5.0, "sample_size": 12}]}
    call_state = {"n": 0}

    from app.services import kpi_online_sync_service as svc

    def fake_get(url: str, timeout_sec: float = 10.0, headers: dict | None = None):
        _ = url
        _ = timeout_sec
        _ = headers
        call_state["n"] += 1
        if call_state["n"] == 1:
            raise TimeoutError("transient timeout")
        return 200, payload

    monkeypatch.setattr(svc, "_http_get_json", fake_get)
    monkeypatch.setenv("KPI_TASK_SYSTEM_URL", "https://example.test/task")
    monkeypatch.setenv("KPI_REVIEW_SYSTEM_URL", "")
    monkeypatch.setenv("KPI_PROJECT_SYSTEM_URL", "")

    resp = client.post(
        "/api/v1/metrics/kpi/sync",
        json={"strict": True, "sources": ["task_system"]},
        headers={"X-User-Role": "product_owner"},
    )
    assert resp.status_code == 200
    report = resp.get_json()["report"]
    assert report["status"] in {"success", "partial"}
    assert report["retry_cases"] >= 1
    assert report["retry_successes"] >= 1
