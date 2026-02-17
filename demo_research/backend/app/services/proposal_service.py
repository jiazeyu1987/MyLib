from __future__ import annotations

from datetime import datetime

from .time_utils import utc_iso


REQUIRED_TEMPLATE_SECTIONS = [
    "## 1. 目标定义",
    "## 2. 候选路线评分",
    "## 3. 推荐结论",
    "## 4. 关键实验计划",
    "## 5. 风险与缓解动作",
    "## 6. 证据链（节选）",
    "## 7. 待确认问题",
]


def _top_risk_actions(route_scores: list[dict]) -> list[str]:
    actions = []
    for route in route_scores[:3]:
        route_name = route.get("route_name", route.get("route_code", "Route"))
        gates = route.get("gate_hits", [])
        if "G1" in gates:
            actions.append(f"{route_name}: 补充工艺窗口DOE与小批量试产验证。")
        if "G2" in gates:
            actions.append(f"{route_name}: 补充成本拆解并做供应链压力测试。")
        if "G3" in gates:
            actions.append(f"{route_name}: 补充证据覆盖，至少增加3条高可信来源。")
        if "G4" in gates:
            actions.append(f"{route_name}: 明确关键实验与里程碑。")
    return actions[:6]


def build_proposal_markdown(
    payload: dict, score_result: dict, evidence_bundle: list, *, blocked_by_coverage: bool
) -> str:
    proposal_id = payload.get("proposal_id", "P-UNKNOWN")
    objective = payload.get("objective", "未提供目标描述")
    constraints = payload.get("constraints") or payload.get("route_analysis", {}).get("constraints") or {}
    route_scores = score_result.get("route_scores", [])
    best_route = score_result.get("best_route", "N/A")
    decision = score_result.get("decision", "supplementary_validation")
    model_version = score_result.get("model_version", "score-v1.3")

    route_lines = []
    for item in route_scores:
        route_lines.append(
            f"- {item.get('route_code', 'R?')} {item.get('route_name', 'Route')}: "
            f"adjusted_total={item.get('adjusted_total')} decision={item.get('decision')} "
            f"gates={','.join(item.get('gate_hits', [])) if item.get('gate_hits') else 'none'}"
        )

    experiment_lines = []
    for route in route_scores:
        name = route.get("route_name", route.get("route_code", "Route"))
        for experiment in route.get("key_experiments", [])[:3]:
            experiment_lines.append(f"- {name}: {experiment}")

    risk_lines = _top_risk_actions(route_scores)

    evidence_lines = []
    for idx, ev in enumerate(evidence_bundle[:10], start=1):
        evidence_lines.append(f"{idx}. [{ev.get('source_id', 'unknown')}] {ev.get('snippet', '')[:140]}")

    markdown = [
        f"# 立项建议书 {proposal_id}",
        "",
        f"- 生成时间: {utc_iso()}",
        f"- 模型版本: {model_version}",
        "",
        "## 1. 目标定义",
        f"- 目标: {objective}",
        f"- 约束: {constraints or '未提供'}",
        "",
        "## 2. 候选路线评分",
        *(route_lines or ["- 无路线评分数据"]),
        "",
        "## 3. 推荐结论",
        f"- 推荐路线: {best_route}",
        f"- 决策建议: {decision}",
        "- 推荐说明: 已结合评分、门槛与证据覆盖率综合判定。",
        "",
        "## 4. 关键实验计划",
        *(experiment_lines or ["- 待补充关键实验"]),
        "",
        "## 5. 风险与缓解动作",
        *(risk_lines or ["- 未发现显著门槛风险"]),
        "",
        "## 6. 证据链（节选）",
        *(evidence_lines or ["- 暂无证据"]),
        "",
        "## 7. 待确认问题",
        "- 当前结论依赖公开与内部样本数据，需在下一评审周期确认参数边界。",
        "- 关键里程碑与预算边界需与工艺、采购、制造联合复核。",
    ]
    if blocked_by_coverage:
        markdown.extend(
            [
                "",
                "## 附加提示",
                "- 当前证据覆盖率低于80%，建议书已自动降级为“补充验证”。",
            ]
        )
    return "\n".join(markdown)


def evaluate_template_completeness(markdown: str) -> tuple[float, list[str]]:
    missing_sections = [section for section in REQUIRED_TEMPLATE_SECTIONS if section not in markdown]
    completeness = round((len(REQUIRED_TEMPLATE_SECTIONS) - len(missing_sections)) / len(REQUIRED_TEMPLATE_SECTIONS), 3)
    return completeness, missing_sections
