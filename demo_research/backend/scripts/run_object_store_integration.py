from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.object_storage_service import list_object_versions, store_ingest_text
from app.services.time_utils import utc_iso


def main() -> int:
    parser = argparse.ArgumentParser(description="Run object storage integration + versioning smoke test.")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    source_id = f"OBJ-INTEGRATION-{uuid4().hex[:8]}".upper()
    app = create_app()
    with app.app_context():
        first = store_ingest_text(source_id=source_id, text="object storage integration v1", filename_hint="integration.txt")
        second = store_ingest_text(source_id=source_id, text="object storage integration v2", filename_hint="integration.txt")
        versions = list_object_versions(source_id=source_id, limit=10)

    checks = {
        "write_success": bool(first.get("url_or_ref")) and bool(second.get("url_or_ref")),
        "version_id_exists": bool(first.get("version_id")) and bool(second.get("version_id")),
        "version_incremental": int(second.get("version_seq") or 0) >= int(first.get("version_seq") or 0),
        "manifest_records": len(versions) >= 2,
    }
    status = "pass" if all(checks.values()) else "fail"
    report = {
        "generated_at": utc_iso(),
        "status": status,
        "checks": checks,
        "sample": {
            "source_id": source_id,
            "first": first,
            "second": second,
            "versions_count": len(versions),
        },
    }
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")
    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

