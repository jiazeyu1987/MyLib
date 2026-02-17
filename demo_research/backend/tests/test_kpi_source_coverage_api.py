from __future__ import annotations


def test_kpi_import_and_source_coverage(client):
    task_import_resp = client.post(
        "/api/v1/metrics/kpi/import",
        json={
            "source": "task_system",
            "items": [
                {"kpi_id": "K1", "value": 5.6, "sample_size": 15, "notes": "task export"},
                {"kpi_id": "K2", "value": 1.8, "sample_size": 13, "notes": "task export"},
            ],
        },
    )
    assert task_import_resp.status_code == 200
    task_report = task_import_resp.get_json()
    assert task_report["imported"] == 2
    assert task_report["failed"] == 0

    review_import_resp = client.post(
        "/api/v1/metrics/kpi/import",
        json={
            "source": "review_system",
            "items": [
                {"kpi_id": "K3", "value": 0.7, "sample_size": 24},
                {"kpi_id": "K5", "value": 0.96, "sample_size": 120},
                {"kpi_id": "K6", "value": 8.4, "sample_size": 17},
                {"kpi_id": "K7", "value": 0.64, "sample_size": 16},
            ],
        },
    )
    assert review_import_resp.status_code == 200
    review_report = review_import_resp.get_json()
    assert review_report["imported"] == 4
    assert review_report["failed"] == 0

    project_import_resp = client.post(
        "/api/v1/metrics/kpi/import",
        json={
            "source": "project_system",
            "items": [{"kpi_id": "K4", "value": 0.22, "sample_size": 12}],
        },
    )
    assert project_import_resp.status_code == 200
    project_report = project_import_resp.get_json()
    assert project_report["imported"] == 1
    assert project_report["failed"] == 0

    coverage_resp = client.get("/api/v1/metrics/kpi/source-coverage?days=365")
    assert coverage_resp.status_code == 200
    summary = coverage_resp.get_json()["summary"]
    assert summary["kpi_count"] >= 7
    assert summary["real_source_ratio"] >= 1.0
    for source_type in ["task_system", "review_system", "project_system"]:
        assert source_type in summary["by_source"]
