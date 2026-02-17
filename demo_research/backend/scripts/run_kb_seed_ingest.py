from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
PROJECT_ROOT = BACKEND_ROOT.parent
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.time_utils import utc_iso


def _load_documents(path: Path) -> list[dict]:
    if not path.exists():
        raise FileNotFoundError(f"documents file not found: {path}")
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("documents file must be a JSON list")
    rows = [item for item in payload if isinstance(item, dict)]
    if not rows:
        raise ValueError("documents file is empty")
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Run batched ingest for KB seed documents.")
    parser.add_argument(
        "--documents",
        type=str,
        default=str(PROJECT_ROOT / "doc/spec/assets/kb_test_seed_documents.json"),
    )
    parser.add_argument("--batch-size", type=int, default=20)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    doc_path = Path(args.documents)
    rows = _load_documents(doc_path)
    batch_size = max(1, min(int(args.batch_size), 1000))

    app = create_app()
    batch_reports = []
    with app.app_context():
        with app.test_client() as client:
            for start in range(0, len(rows), batch_size):
                batch_rows = rows[start : start + batch_size]
                inferred_type = str(batch_rows[0].get("source_type") or "unknown")
                payload = {
                    "source_type": inferred_type,
                    "documents": batch_rows,
                }
                idem_key = f"kb-seed-ingest-{start}-{uuid4().hex[:8]}"
                resp = client.post(
                    "/api/v1/ingest/jobs",
                    json=payload,
                    headers={"Idempotency-Key": idem_key},
                )
                body = resp.get_json(silent=True) or {}
                data = dict(body)
                batch_reports.append(
                    {
                        "batch_start": start,
                        "batch_size": len(batch_rows),
                        "status_code": int(resp.status_code),
                        "job_id": data.get("job_id"),
                        "success_count": int(data.get("success_count") or 0),
                        "failed_count": int(data.get("failed_count") or 0),
                        "duplicate_count": int(data.get("duplicate_count") or 0),
                        "completeness_rate": float(data.get("completeness_rate") or 0.0),
                        "dedupe_accuracy": float(data.get("dedupe_accuracy") or 0.0),
                    }
                )

    total_rows = len(rows)
    success_total = sum(item["success_count"] for item in batch_reports)
    failed_total = sum(item["failed_count"] for item in batch_reports)
    duplicate_total = sum(item["duplicate_count"] for item in batch_reports)
    accepted_total = success_total + duplicate_total
    processed_total = success_total + failed_total + duplicate_total
    success_rate = round(success_total / max(1, total_rows), 4)
    accepted_rate = round(accepted_total / max(1, total_rows), 4)
    completeness_avg = round(
        sum(item["completeness_rate"] for item in batch_reports) / max(1, len(batch_reports)),
        4,
    )
    dedupe_avg = round(
        sum(item["dedupe_accuracy"] for item in batch_reports) / max(1, len(batch_reports)),
        4,
    )
    checks = {
        "accepted_rate_ge_0_98": accepted_rate >= 0.98,
        "completeness_ge_0_95": completeness_avg >= 0.95,
        "dedupe_ge_0_95": dedupe_avg >= 0.95,
        "all_batches_http_200": all(item["status_code"] == 200 for item in batch_reports),
        "processed_equals_total": processed_total == total_rows,
    }
    status = "pass" if all(checks.values()) else "fail"
    report = {
        "run_id": f"kb-ingest-{uuid4().hex[:10]}",
        "generated_at": utc_iso(),
        "documents_file": str(doc_path),
        "batch_size": batch_size,
        "summary": {
            "total_rows": total_rows,
            "success_total": success_total,
            "failed_total": failed_total,
            "duplicate_total": duplicate_total,
            "accepted_total": accepted_total,
            "processed_total": processed_total,
            "success_rate": success_rate,
            "accepted_rate": accepted_rate,
            "completeness_avg": completeness_avg,
            "dedupe_accuracy_avg": dedupe_avg,
        },
        "checks": checks,
        "status": status,
        "batches": batch_reports,
    }

    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
