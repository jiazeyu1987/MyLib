from __future__ import annotations

import argparse
import json
import time
import sys
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app


def _score_result() -> dict:
    return {
        "route_scores": [
            {
                "route_code": "R1",
                "route_name": "Route Alpha",
                "route_desc": "high thermal and manufacturable route",
                "sub_scores": {
                    "technical_feasibility": 82,
                    "manufacturability": 78,
                    "cost_feasibility": 74,
                    "differentiation": 71,
                    "strategic_fit": 76,
                },
                "total_score": 78.4,
                "adjusted_total": 77.9,
                "decision": "recommend",
                "gate_hits": [],
                "key_experiments": ["DOE process window validation"],
                "model_version": "score-v1.3",
            }
        ],
        "best_route": "R1",
        "decision": "recommend",
        "total_score": 78.4,
        "adjusted_total": 77.9,
        "model_version": "score-v1.3",
    }


def _evidence_bundle() -> list[dict]:
    return [
        {"source_id": "PAPER-001", "snippet": "thermal evidence", "date": "2026-01-01", "confidence": 0.9, "relevance_score": 0.88},
        {"source_id": "PATENT-001", "snippet": "patent evidence", "date": "2026-01-02", "confidence": 0.86, "relevance_score": 0.86},
        {"source_id": "COMP-001", "snippet": "competitor evidence", "date": "2026-01-03", "confidence": 0.82, "relevance_score": 0.81},
        {"source_id": "PEER-001", "snippet": "peer evidence", "date": "2026-01-04", "confidence": 0.8, "relevance_score": 0.8},
        {"source_id": "STD-001", "snippet": "standard evidence", "date": "2026-01-05", "confidence": 0.78, "relevance_score": 0.79},
    ]


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    idx = max(0, int(len(ordered) * 0.95) - 1)
    return int(ordered[idx])


def main() -> int:
    parser = argparse.ArgumentParser(description="Run FR6 batch proposal validation.")
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    total = max(1, min(int(args.samples), 200))
    app = create_app()
    success = 0
    completeness_values: list[float] = []
    latency_ms: list[int] = []
    failures = []

    with app.app_context():
        client = app.test_client()
        for idx in range(total):
            proposal_id = f"P-fr6-script-{idx}-{uuid4().hex[:6]}"
            start = time.perf_counter()
            resp = client.post(
                "/api/v1/proposals",
                json={
                    "proposal_id": proposal_id,
                    "objective": "fr6 batch validation script",
                    "constraints": {"target_unit_cost": 1.2, "timeline_month": 6},
                    "score_result": _score_result(),
                    "evidence_bundle": _evidence_bundle(),
                },
                headers={"Idempotency-Key": f"fr6-script-{idx}-{uuid4().hex[:6]}"},
            )
            latency_ms.append(int((time.perf_counter() - start) * 1000))
            if resp.status_code != 200:
                failures.append({"index": idx, "status_code": resp.status_code})
                continue
            body = resp.get_json() or {}
            if body.get("status") == "success":
                success += 1
            completeness_values.append(float(body.get("template_completeness") or 0.0))

    success_rate = round(success / max(1, total), 4)
    completeness_avg = round(sum(completeness_values) / max(1, len(completeness_values)), 4)
    report = {
        "samples": total,
        "success_count": success,
        "success_rate": success_rate,
        "template_completeness_avg": completeness_avg,
        "proposal_p95_ms": _p95(latency_ms),
        "failures": failures,
        "checks": {
            "success_rate_ge_0_98": success_rate >= 0.98,
            "template_completeness_ge_0_98": completeness_avg >= 0.98,
        },
    }
    report["status"] = "pass" if all(report["checks"].values()) else "fail"
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)

    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and report["status"] != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
