from __future__ import annotations

import copy
from pathlib import Path

import jsonschema
import yaml


def _load_spec() -> dict:
    spec_file = Path(__file__).resolve().parents[2] / "doc" / "spec" / "assets" / "openapi_mvp.yaml"
    return yaml.safe_load(spec_file.read_text(encoding="utf-8"))


def _resolve_pointer(spec: dict, pointer: str):
    current = spec
    for part in pointer.lstrip("#/").split("/"):
        current = current[part]
    return current


def _normalize_nullable(schema: dict) -> dict:
    if schema.get("nullable") and "type" in schema and isinstance(schema["type"], str):
        schema["type"] = [schema["type"], "null"]
    schema.pop("nullable", None)
    return schema


def _resolve_schema(schema: dict, spec: dict) -> dict:
    schema = copy.deepcopy(schema)
    if "$ref" in schema:
        base = copy.deepcopy(_resolve_pointer(spec, schema["$ref"]))
        schema.pop("$ref")
        base.update(schema)
        schema = base
    schema = _normalize_nullable(schema)
    for key, value in list(schema.items()):
        if isinstance(value, dict):
            schema[key] = _resolve_schema(value, spec)
        elif isinstance(value, list):
            schema[key] = [_resolve_schema(item, spec) if isinstance(item, dict) else item for item in value]
    return schema


def _request_schema(spec: dict, path: str, method: str = "post") -> dict:
    schema = spec["paths"][path][method]["requestBody"]["content"]["application/json"]["schema"]
    return _resolve_schema(schema, spec)


def test_openapi_request_payload_examples_are_schema_valid():
    spec = _load_spec()

    payloads = [
        ("/ingest/jobs", {"source_type": "paper", "documents": [{"source_format": "text", "title": "a", "content": "b"}]}),
        ("/query", {"query_text": "thermal", "top_k": 10, "page_size": 5}),
        ("/evidence", {"claim_text": "manufacturable on existing line"}),
        ("/score", {"route_candidates": ["A", "B"], "constraints": {"target_unit_cost": 1.2}}),
        ("/score/evaluate", {"route_candidates": ["A", "B"], "expected_total": 70.0}),
        ("/proposals", {"proposal_id": "P-1", "objective": "obj", "score_result": {"route_scores": []}}),
        ("/proposals/edit", {"proposal_id": "P-1", "edited_md": "# edited"}),
        ("/proposals/confirm", {"proposal_id": "P-1", "approved": True}),
        ("/trend", {"topic": "thermal", "time_window": "12m", "allow_fallback": True}),
        ("/trend/weekly/run", {"topics": ["thermal", "battery"], "time_window": "12m"}),
        ("/feedback", {"proposal_id": "P-1", "review_id": "R-1", "adopted": False, "reason": "more validation"}),
        ("/feedback/weights/proposal", {"limit": 30}),
        (
            "/feedback/weights/approve",
            {
                "approver": "pm",
                "reason": "close loop for MVP",
                "proposed_section_weights": {
                    "technical_feasibility": 0.31,
                    "manufacturability": 0.26,
                    "cost_feasibility": 0.18,
                    "differentiation": 0.15,
                    "strategic_fit": 0.10,
                },
            },
        ),
        ("/feedback/weights/rollback", {"operator": "pm", "reason": "rollback test"}),
        ("/metrics/acceptance/run", {"days": 30}),
        (
            "/metrics/acceptance/run",
            {
                "days": 14,
                "app_version": "mvp-1.2.0",
                "environment": "ci",
                "dataset_snapshot_id": "acc-ds-20260216",
                "triggered_by": "schedule",
            },
        ),
    ]

    for path, payload in payloads:
        schema = _request_schema(spec, path, "post")
        jsonschema.Draft7Validator(schema).validate(payload)
