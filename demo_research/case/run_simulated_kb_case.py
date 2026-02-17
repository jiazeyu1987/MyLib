from __future__ import annotations

import json
import os
import sys
from datetime import datetime
from pathlib import Path
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
BACKEND_ROOT = ROOT / "backend"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _batched(items: list[dict], size: int):
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def _to_evidence_bundle(results: list[dict], top_n: int = 8) -> list[dict]:
    bundle = []
    for row in results[:top_n]:
        bundle.append(
            {
                "source_id": row.get("source_ref"),
                "snippet": row.get("evidence_snippet") or row.get("summary") or "",
                "date": row.get("published_at"),
                "confidence": row.get("confidence", 0.7),
                "relevance_score": row.get("semantic_score", row.get("confidence", 0.7)),
            }
        )
    return bundle


def _make_markdown(report: dict) -> str:
    run = report["run"]
    counts = report["counts"]
    quality = report["quality"]
    support = report["assistive_rnd_judgement"]

    lines = [
        f"# Case 演练报告（{run['run_id']}）",
        "",
        "## 1. 运行信息",
        f"- 运行时间：{run['generated_at']}",
        f"- 数据库：`{run['database']}`",
        "",
        "## 2. 可获取数据规模",
        f"- 初始模拟知识库入库（有效）：`{counts['seed_db_docs']}` 条",
        f"- 外部增量采集拉取：`{counts['external_fetched_total']}` 条",
        f"- 外部增量采集入库：`{counts['external_ingested_total']}` 条",
        f"- 最终知识库总量：`{counts['final_db_docs']}` 条",
        "",
        "### 分类型总量",
        f"- paper: `{counts['by_source_type'].get('paper', 0)}`",
        f"- patent: `{counts['by_source_type'].get('patent', 0)}`",
        f"- competitor: `{counts['by_source_type'].get('competitor', 0)}`",
        f"- peer: `{counts['by_source_type'].get('peer', 0)}`",
        f"- supply_chain: `{counts['by_source_type'].get('supply_chain', 0)}`",
        f"- standard: `{counts['by_source_type'].get('standard', 0)}`",
        f"- market: `{counts['by_source_type'].get('market', 0)}`",
        "",
        "## 3. 能力验证摘要",
        f"- Query Top5 命中率：`{quality['query_top5_hit_rate']}`",
        f"- Evidence 覆盖率均值：`{quality['evidence_coverage_avg']}`",
        f"- Trend 状态：`{quality['trend_status']}`",
        f"- Proposal 生成状态：`{quality['proposal_status']}`",
        f"- Score 决策：`{quality['score_decision']}`",
        "",
        "## 4. 是否可辅助研发",
        f"- 结论：`{'可以' if support['can_assist_rnd'] else '暂不可以'}`",
    ]
    if support["can_assist_rnd"]:
        lines.extend(
            [
                "- 说明：当前模拟演练已满足检索、证据、趋势、评分与建议书闭环，可用于辅助研发立项与路线评审。",
                "",
                "## 5. 不足与原因分析",
                "- 当前未发现阻塞性不足（本轮 case 条件下）。",
            ]
        )
    else:
        lines.extend(["", "## 5. 不足与原因分析"])
        for reason in support["reasons"]:
            lines.append(f"- {reason}")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    run_id = f"case-{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    db_path = BACKEND_ROOT / "data" / f"{run_id}.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_path.as_posix()}"

    case_output_dir = ROOT / "case" / "outputs"
    case_output_dir.mkdir(parents=True, exist_ok=True)

    seed_path = ROOT / "doc" / "spec" / "assets" / "kb_test_seed_documents.json"
    query_case_path = ROOT / "doc" / "spec" / "assets" / "kb_test_query_cases.json"

    seed_docs = _load_json(seed_path)
    query_cases = _load_json(query_case_path)

    # Import backend modules after DATABASE_URL is set.
    from app import create_app  # noqa: WPS433
    from app.models import SourceDocument  # noqa: WPS433
    from app.services.external_ingest_service import run_external_ingest_job  # noqa: WPS433
    from app.services.ingest_job_service import run_ingest_documents  # noqa: WPS433

    app = create_app()
    with app.app_context():
        # 1) Seed ingest
        seed_batch_reports = []
        for batch in _batched(seed_docs, 20):
            source_type = str((batch[0] or {}).get("source_type") or "unknown")
            seed_batch_reports.append(run_ingest_documents(source_type, batch))

        seed_db_docs = SourceDocument.query.count()
        by_source_seed = {}
        for row in SourceDocument.query.all():
            by_source_seed[row.source_type] = by_source_seed.get(row.source_type, 0) + 1

        # 2) External ingest
        ext_report = run_external_ingest_job(
            sources=[
                "paper",
                "patent",
                "competitor",
                "peer",
                "supply_chain",
                "standard",
                "market",
            ],
            time_window="24m",
            trigger_source="case",
        )

        final_db_docs = SourceDocument.query.count()
        by_source_final = {}
        for row in SourceDocument.query.all():
            by_source_final[row.source_type] = by_source_final.get(row.source_type, 0) + 1

        # 3) Query + evidence + trend + score + proposal
        client = app.test_client()

        query_hits = 0
        labeled_queries = 0
        query_result_pool = []
        query_case_reports = []
        for case in query_cases:
            payload = {
                "query_text": case.get("query_text"),
                "source_types": case.get("source_types"),
                "time_window": case.get("time_window", "24m"),
                "top_k": int(case.get("top_k", 20)),
                "page_size": int(case.get("page_size", 5)),
                "expected_source_refs": case.get("expected_source_refs", []),
            }
            resp = client.post("/api/v1/query", json=payload)
            body = resp.get_json() or {}
            results = body.get("results") or []
            top5_refs = [item.get("source_ref") for item in results[:5] if item.get("source_ref")]
            expected = [str(x) for x in payload["expected_source_refs"] if str(x).strip()]
            hit = None
            if expected:
                labeled_queries += 1
                hit = any(ref in top5_refs for ref in expected)
                if hit:
                    query_hits += 1
            query_result_pool.extend(results)
            query_case_reports.append(
                {
                    "case_id": case.get("case_id"),
                    "status_code": resp.status_code,
                    "top5_refs": top5_refs,
                    "expected_refs": expected,
                    "top5_hit": hit,
                }
            )

        query_top5_hit_rate = round(query_hits / labeled_queries, 4) if labeled_queries else None

        evidence_claims = [
            "high thermal conductivity route and patent barrier",
            "competitor teardown and process window risk",
            "peer roadmap and market timing",
            "cost capex and manufacturability evidence",
        ]
        evidence_cov = []
        for claim in evidence_claims:
            resp = client.post(
                "/api/v1/evidence",
                json={
                    "claim_text": claim,
                    "source_types": [
                        "paper",
                        "patent",
                        "competitor",
                        "peer",
                        "supply_chain",
                        "standard",
                        "market",
                    ],
                    "time_window": "24m",
                    "strict_mode": True,
                    "min_coverage": 0.8,
                },
            )
            body = resp.get_json() or {}
            evidence_cov.append(float(body.get("coverage_rate") or 0.0))
        evidence_coverage_avg = round(sum(evidence_cov) / len(evidence_cov), 4) if evidence_cov else 0.0

        trend_resp = client.post(
            "/api/v1/trend/weekly/run",
            json={"topics": ["thermal", "patent", "competitor"], "time_window": "12m", "allow_fallback": True},
        )
        trend_body = trend_resp.get_json() or {}
        trend_status = str(trend_body.get("status") or "")

        route_resp = client.post(
            "/api/v1/routes/generate",
            json={
                "objective": "Develop high thermal conductivity route with manufacturability constraints",
                "constraints": {"target_unit_cost": 1.0, "timeline_month": 6},
                "evidence_bundle": _to_evidence_bundle(query_result_pool, top_n=10),
                "min_routes": 3,
            },
        )
        route_body = route_resp.get_json() or {}
        route_candidates = route_body.get("route_candidates") or []

        score_resp = client.post(
            "/api/v1/score",
            json={
                "objective": "high thermal conductivity route decision support",
                "route_candidates": route_candidates,
                "constraints": {"target_unit_cost": 1.0},
                "evidence_bundle": _to_evidence_bundle(query_result_pool, top_n=10),
            },
        )
        score_body = score_resp.get_json() or {}
        score_decision = str(score_body.get("decision") or "")

        proposal_id = f"CASE-PROP-{uuid4().hex[:8]}"
        proposal_resp = client.post(
            "/api/v1/proposals",
            headers={"Idempotency-Key": f"case-proposal-{uuid4().hex[:8]}"},
            json={
                "proposal_id": proposal_id,
                "objective": "Case simulation proposal generation",
                "constraints": {"target_unit_cost": 1.0},
                "score_result": score_body,
                "evidence_bundle": _to_evidence_bundle(query_result_pool, top_n=10),
            },
        )
        proposal_body = proposal_resp.get_json() or {}
        proposal_status = str(proposal_body.get("status") or "")

        # 4) Assistive judgement
        checks = {
            "data_volume_ready": final_db_docs >= 250,
            "core_source_coverage_ready": all(
                by_source_final.get(k, 0) >= 15
                for k in ["paper", "patent", "competitor", "peer", "supply_chain", "standard", "market"]
            ),
            "query_top5_ready": (query_top5_hit_rate or 0.0) >= 0.70,
            "evidence_ready": evidence_coverage_avg >= 0.80,
            "trend_ready": trend_status in {"success", "partial"},
            "score_ready": score_decision in {"recommend", "supplementary_validation"},
            "proposal_ready": proposal_status == "success",
        }
        can_assist = all(checks.values())
        reasons = []
        if not checks["data_volume_ready"]:
            reasons.append(f"知识库总量不足（当前 {final_db_docs}）。")
        if not checks["core_source_coverage_ready"]:
            reasons.append(
                "核心外部来源覆盖不足（paper/patent/competitor/peer/supply_chain/standard/market 至少一个低于阈值）。"
            )
        if not checks["query_top5_ready"]:
            reasons.append(f"Top5 命中率不足（当前 {query_top5_hit_rate}）。")
        if not checks["evidence_ready"]:
            reasons.append(f"证据覆盖率不足（当前 {evidence_coverage_avg}）。")
        if not checks["trend_ready"]:
            reasons.append(f"趋势任务状态异常（{trend_status}）。")
        if not checks["score_ready"]:
            reasons.append(f"评分决策不具备立项辅助意义（{score_decision}）。")
        if not checks["proposal_ready"]:
            reasons.append(f"建议书生成失败（{proposal_status}）。")

        report = {
            "run": {
                "run_id": run_id,
                "generated_at": datetime.now().isoformat(timespec="seconds"),
                "database": str(db_path),
            },
            "counts": {
                "seed_docs_input": len(seed_docs),
                "seed_db_docs": seed_db_docs,
                "external_fetched_total": int((ext_report.get("stats") or {}).get("total_fetched", 0)),
                "external_ingested_total": int((ext_report.get("stats") or {}).get("total_ingested", 0)),
                "final_db_docs": final_db_docs,
                "by_source_type_seed": by_source_seed,
                "by_source_type": by_source_final,
            },
            "quality": {
                "query_labeled_cases": labeled_queries,
                "query_top5_hit_count": query_hits,
                "query_top5_hit_rate": query_top5_hit_rate,
                "evidence_coverage_avg": evidence_coverage_avg,
                "trend_status": trend_status,
                "route_count": len(route_candidates),
                "score_decision": score_decision,
                "proposal_status": proposal_status,
            },
            "assistive_rnd_judgement": {
                "can_assist_rnd": can_assist,
                "checks": checks,
                "reasons": reasons,
            },
            "artifacts": {
                "seed_batch_reports": seed_batch_reports,
                "external_ingest_report": ext_report,
                "query_case_reports": query_case_reports,
                "proposal_id": proposal_id,
            },
        }

    json_path = case_output_dir / f"{run_id}_report.json"
    md_path = case_output_dir / f"{run_id}_summary.md"
    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    md_path.write_text(_make_markdown(report), encoding="utf-8")
    print(json.dumps({"report_json": str(json_path), "report_md": str(md_path), "can_assist_rnd": report["assistive_rnd_judgement"]["can_assist_rnd"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
