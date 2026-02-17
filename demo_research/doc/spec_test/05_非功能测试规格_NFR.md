# 05 非功能测试规格（NFR，优化版）

来源：`doc/spec/04_非功能需求规格_NFR.md`

## 1. NFR 指标阈值

| 指标 | 阈值 |
|---|---|
| Query P95 | < 5 秒 |
| Proposal P95 | < 10 分钟 |
| Trend Batch P95（100主题） | < 30 分钟 |
| 月可用性 | >= 99.0% |
| 重试后成功率 | >= 98% |
| 单份建议书成本 | <= 80 元 |
| trace 覆盖率 | 100% |
| 失败请求错误码覆盖率 | 100% |

## 2. 测试执行

1. 性能压测：`run_nfr_benchmark.py`
2. 稳态压测：`run_nfr_steady_state.py`
3. 外采稳态：`generate_external_stability_report.py`
4. 可观测性联调：`run_observability_integration.py`
5. 对象存储联调：`run_object_store_integration.py`

## 3. 证据要求

1. 每轮 NFR 必须输出 JSON 报告并记录执行环境。
2. 报告必须包含阈值、实际值、checks、overall_status。
3. 环境变更超过 20% 必须重建 NFR 基线。

## 4. 判定规则

1. 所有 checks=pass 才可判定 NFR 通过。
2. 任一阻断项 fail 触发 No-Go 并进入处置流程。
