from __future__ import annotations


def build_weight_adjustment_suggestion(
    *, adopted: bool, reason: str, stage_result: str | None, model_version: str = "score-v1.3"
) -> dict:
    reason_lower = (reason or "").lower()
    deltas = {
        "technical_feasibility": 0.0,
        "manufacturability": 0.0,
        "cost_feasibility": 0.0,
        "differentiation": 0.0,
        "strategic_fit": 0.0,
    }
    rationale = []

    if not adopted:
        if any(k in reason_lower for k in ["cost", "成本", "price", "预算"]):
            deltas["cost_feasibility"] += 0.03
            deltas["differentiation"] -= 0.01
            rationale.append("评审未采纳且成本相关，建议提高成本可行性权重。")
        if any(k in reason_lower for k in ["manufact", "产线", "工艺", "yield", "良率"]):
            deltas["manufacturability"] += 0.03
            deltas["technical_feasibility"] -= 0.01
            rationale.append("评审未采纳且制造风险明显，建议提高可制造性权重。")
        if any(k in reason_lower for k in ["evidence", "证据", "insufficient", "数据不足"]):
            rationale.append("证据不足场景应提高证据覆盖门槛，不建议直接调高推荐阈值。")
    else:
        rationale.append("已采纳结论，保持当前权重，仅记录为正样本。")

    # Normalize so that weight delta sum remains close to zero.
    total_delta = sum(deltas.values())
    if abs(total_delta) > 1e-8:
        adjust = round(total_delta / len(deltas), 4)
        for key in deltas:
            deltas[key] = round(deltas[key] - adjust, 4)

    return {
        "model_version": model_version,
        "stage_result": stage_result or "unknown",
        "suggested_weight_delta": deltas,
        "rationale": rationale or ["无显著信号，建议维持当前权重。"],
    }
