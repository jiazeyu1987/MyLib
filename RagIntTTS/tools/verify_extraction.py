from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify extracted RagInt TTS files against source files.")
    parser.add_argument("--source-root", required=True, help="Absolute source repo root.")
    parser.add_argument("--dest-root", required=True, help="Absolute extraction root.")
    parser.add_argument("--manifest", required=True, help="Path to extraction-manifest.json.")
    args = parser.parse_args()

    source_root = Path(args.source_root).resolve()
    dest_root = Path(args.dest_root).resolve()
    manifest_path = Path(args.manifest).resolve()

    manifest = load_manifest(manifest_path)
    files = manifest.get("files")
    if not isinstance(files, list):
        raise SystemExit("Manifest is missing a valid `files` array.")

    mismatches: list[dict] = []
    matched = 0

    for item in files:
        source_rel = str(item.get("source_rel_path") or "").replace("\\", "/")
        dest_rel = str(item.get("dest_rel_path") or "").replace("\\", "/")
        expected_sha = str(item.get("sha256") or "").strip().lower()

        source_path = (source_root / source_rel).resolve()
        dest_path = (dest_root / dest_rel).resolve()

        status = "matched"
        detail = ""

        if not source_path.exists():
            status = "missing_source"
            detail = "source file does not exist"
        elif not dest_path.exists():
            status = "missing_dest"
            detail = "destination file does not exist"
        else:
            source_sha = sha256_file(source_path)
            dest_sha = sha256_file(dest_path)
            if expected_sha and source_sha != expected_sha:
                status = "manifest_source_mismatch"
                detail = "manifest sha256 does not match source"
            elif source_sha != dest_sha:
                status = "content_mismatch"
                detail = "source and destination sha256 differ"

        if status == "matched":
            matched += 1
        else:
            mismatches.append(
                {
                    "source_rel_path": source_rel,
                    "dest_rel_path": dest_rel,
                    "status": status,
                    "detail": detail,
                }
            )

    summary = {
        "manifest": str(manifest_path),
        "source_root": str(source_root),
        "dest_root": str(dest_root),
        "total_files": len(files),
        "matched_files": matched,
        "mismatched_files": len(mismatches),
        "status": "ok" if not mismatches else "error",
    }
    print(json.dumps({"summary": summary, "mismatches": mismatches}, ensure_ascii=False, indent=2))
    return 0 if not mismatches else 1


if __name__ == "__main__":
    raise SystemExit(main())
