from __future__ import annotations

import argparse
import csv
import html
import json
import sqlite3
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Iterable


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_REPORT = ROOT / "case" / "outputs" / "latest_report.json"
DEFAULT_SUMMARY = ROOT / "case" / "outputs" / "latest_summary.md"
DEFAULT_OUT_DIR = ROOT / "case" / "downloads"


def _md_table(headers: list[str], rows: list[list[str]]) -> str:
    if not headers:
        return ""
    head = "| " + " | ".join(headers) + " |"
    sep = "| " + " | ".join(["---"] * len(headers)) + " |"
    body = ["| " + " | ".join(row) + " |" for row in rows]
    return "\n".join([head, sep, *body])


def _write_csv(path: Path, headers: list[str], rows: Iterable[list[object]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(headers)
        for row in rows:
            writer.writerow(row)


def _fetch_docs(db_path: Path, source_type: str | None = None) -> list[dict]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    if source_type:
        cur.execute(
            """
            SELECT source_id, source_type, title, summary, published_at, captured_at, confidence, url_or_ref
            FROM source_documents
            WHERE source_type=?
            ORDER BY datetime(captured_at) DESC
            """,
            (source_type,),
        )
    else:
        cur.execute(
            """
            SELECT source_id, source_type, title, summary, published_at, captured_at, confidence, url_or_ref
            FROM source_documents
            ORDER BY datetime(captured_at) DESC
            """
        )
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    return rows


def _to_html(report: dict, markdown_text: str) -> str:
    run = report.get("run") or {}
    title = f"Case Readable Report - {run.get('run_id', 'unknown')}"
    escaped_md = html.escape(markdown_text)
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{html.escape(title)}</title>
  <style>
    body {{
      font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      margin: 24px auto;
      max-width: 1080px;
      line-height: 1.6;
      color: #1f2937;
      padding: 0 16px;
      background: #f8fafc;
    }}
    .panel {{
      background: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 20px;
      box-shadow: 0 3px 12px rgba(0,0,0,0.04);
    }}
    h1 {{ margin-top: 0; font-size: 26px; }}
    .meta {{ color: #475569; font-size: 14px; }}
    pre {{
      white-space: pre-wrap;
      word-break: break-word;
      background: #0f172a;
      color: #e2e8f0;
      padding: 16px;
      border-radius: 10px;
      overflow: auto;
    }}
  </style>
</head>
<body>
  <div class="panel">
    <h1>{html.escape(title)}</h1>
    <div class="meta">
      生成时间: {html.escape(datetime.now().isoformat(timespec="seconds"))}
    </div>
    <pre>{escaped_md}</pre>
  </div>
</body>
</html>
"""


def export_bundle(report_path: Path, summary_path: Path | None, out_dir: Path) -> dict:
    report = json.loads(report_path.read_text(encoding="utf-8"))
    run = report.get("run") or {}
    run_id = str(run.get("run_id") or f"case-{datetime.now().strftime('%Y%m%d_%H%M%S')}")
    db_path = Path(str(run.get("database") or "")).resolve()
    if not db_path.exists():
        raise FileNotFoundError(f"database not found: {db_path}")

    out_dir.mkdir(parents=True, exist_ok=True)
    bundle_dir = out_dir / run_id
    bundle_dir.mkdir(parents=True, exist_ok=True)

    # Copy raw report for traceability.
    raw_report_copy = bundle_dir / f"{run_id}_report_raw.json"
    raw_report_copy.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if summary_path and summary_path.exists():
        raw_summary_copy = bundle_dir / f"{run_id}_summary_raw.md"
        raw_summary_copy.write_text(summary_path.read_text(encoding="utf-8"), encoding="utf-8")
    else:
        raw_summary_copy = None

    counts = report.get("counts") or {}
    quality = report.get("quality") or {}
    judge = report.get("assistive_rnd_judgement") or {}
    artifacts = report.get("artifacts") or {}

    # 1) Human-readable markdown
    md_lines = [
        f"# Case 可读报告 ({run_id})",
        "",
        "## 1. 总览",
        f"- 生成时间: `{run.get('generated_at')}`",
        f"- 数据库文件: `{run.get('database')}`",
        f"- 是否可辅助研发: `{'可以' if judge.get('can_assist_rnd') else '暂不可以'}`",
        "",
        "## 2. 数据规模",
        f"- 种子有效入库: `{counts.get('seed_db_docs')}`",
        f"- 外部拉取: `{counts.get('external_fetched_total')}`",
        f"- 外部入库: `{counts.get('external_ingested_total')}`",
        f"- 最终总量: `{counts.get('final_db_docs')}`",
        "",
        "## 3. 质量指标",
        f"- Query Top5 命中率: `{quality.get('query_top5_hit_rate')}`",
        f"- Evidence 覆盖率: `{quality.get('evidence_coverage_avg')}`",
        f"- Trend 状态: `{quality.get('trend_status')}`",
        f"- Score 决策: `{quality.get('score_decision')}`",
        f"- Proposal 状态: `{quality.get('proposal_status')}`",
        "",
    ]

    reasons = list(judge.get("reasons") or [])
    md_lines.append("## 4. 原因分析")
    if reasons:
        for item in reasons:
            md_lines.append(f"- {item}")
    else:
        md_lines.append("- 本轮满足辅助研发阈值，未触发失败原因。")
    md_lines.append("")

    by_source = counts.get("by_source_type") or {}
    table_rows = [[str(k), str(v)] for k, v in sorted(by_source.items())]
    md_lines.extend(
        [
            "## 5. 分类型数量",
            _md_table(["source_type", "count"], table_rows),
            "",
        ]
    )
    readable_md = "\n".join(md_lines)
    readable_md_path = bundle_dir / f"{run_id}_readable_report.md"
    readable_md_path.write_text(readable_md + "\n", encoding="utf-8")

    readable_html_path = bundle_dir / f"{run_id}_readable_report.html"
    readable_html_path.write_text(_to_html(report, readable_md), encoding="utf-8")

    # 2) CSV exports
    source_types = ["paper", "patent", "competitor", "peer", "task_system", "review_system"]
    for source_type in source_types:
        rows = _fetch_docs(db_path, source_type=source_type)
        csv_path = bundle_dir / f"{run_id}_{source_type}.csv"
        _write_csv(
            csv_path,
            ["source_id", "source_type", "title", "summary", "published_at", "captured_at", "confidence", "url_or_ref"],
            [
                [
                    r.get("source_id"),
                    r.get("source_type"),
                    r.get("title"),
                    r.get("summary"),
                    r.get("published_at"),
                    r.get("captured_at"),
                    r.get("confidence"),
                    r.get("url_or_ref"),
                ]
                for r in rows
            ],
        )

    all_rows = _fetch_docs(db_path, source_type=None)
    all_csv_path = bundle_dir / f"{run_id}_all_documents.csv"
    _write_csv(
        all_csv_path,
        ["source_id", "source_type", "title", "summary", "published_at", "captured_at", "confidence", "url_or_ref"],
        [
            [
                r.get("source_id"),
                r.get("source_type"),
                r.get("title"),
                r.get("summary"),
                r.get("published_at"),
                r.get("captured_at"),
                r.get("confidence"),
                r.get("url_or_ref"),
            ]
            for r in all_rows
        ],
    )

    query_cases = list(artifacts.get("query_case_reports") or [])
    query_csv_path = bundle_dir / f"{run_id}_query_case_reports.csv"
    _write_csv(
        query_csv_path,
        ["case_id", "status_code", "top5_hit", "top5_refs", "expected_refs"],
        [
            [
                item.get("case_id"),
                item.get("status_code"),
                item.get("top5_hit"),
                "|".join(item.get("top5_refs") or []),
                "|".join(item.get("expected_refs") or []),
            ]
            for item in query_cases
        ],
    )

    src_reports = list(((artifacts.get("external_ingest_report") or {}).get("source_reports") or []))
    ext_csv_path = bundle_dir / f"{run_id}_external_source_reports.csv"
    _write_csv(
        ext_csv_path,
        [
            "source_type",
            "provider",
            "status",
            "fetched_count",
            "ingest_success_count",
            "ingest_failed_count",
            "duplicate_count",
            "limit_per_source",
            "time_window",
            "latency_ms",
            "last_cursor",
            "last_published_at",
        ],
        [
            [
                r.get("source_type"),
                r.get("provider"),
                r.get("status"),
                r.get("fetched_count"),
                r.get("ingest_success_count"),
                r.get("ingest_failed_count"),
                r.get("duplicate_count"),
                r.get("limit_per_source"),
                r.get("time_window"),
                r.get("latency_ms"),
                r.get("last_cursor"),
                r.get("last_published_at"),
            ]
            for r in src_reports
        ],
    )

    # 3) Zip bundle
    zip_path = out_dir / f"{run_id}_download_bundle.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for item in bundle_dir.rglob("*"):
            if item.is_file():
                zf.write(item, arcname=item.relative_to(out_dir))

    # 4) Latest aliases for stable download path
    latest_dir = out_dir / "latest"
    latest_dir.mkdir(parents=True, exist_ok=True)
    for item in bundle_dir.rglob("*"):
        if not item.is_file():
            continue
        target = latest_dir / item.name.replace(run_id, "latest")
        target.write_bytes(item.read_bytes())
    latest_zip = out_dir / "latest_download_bundle.zip"
    latest_zip.write_bytes(zip_path.read_bytes())

    result = {
        "run_id": run_id,
        "report_path": str(report_path),
        "database": str(db_path),
        "bundle_dir": str(bundle_dir),
        "bundle_zip": str(zip_path),
        "latest_dir": str(latest_dir),
        "latest_zip": str(latest_zip),
    }
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Export case report into readable downloadable bundle.")
    parser.add_argument("--report", type=str, default=str(DEFAULT_REPORT), help="Path to case report JSON")
    parser.add_argument("--summary", type=str, default=str(DEFAULT_SUMMARY), help="Path to summary markdown")
    parser.add_argument("--out-dir", type=str, default=str(DEFAULT_OUT_DIR), help="Output directory")
    args = parser.parse_args()

    report_path = Path(args.report).resolve()
    if not report_path.exists():
        raise FileNotFoundError(f"report not found: {report_path}")

    summary_path = Path(args.summary).resolve() if args.summary else None
    out_dir = Path(args.out_dir).resolve()

    result = export_bundle(report_path=report_path, summary_path=summary_path, out_dir=out_dir)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
