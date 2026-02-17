# 07 CI/CD 与执行节奏（编码就绪版）

## 1. 节奏矩阵

| 节奏 | 目标 | 主要工作流 | 阻断规则 |
|---|---|---|---|
| PR | 快速质量把关 | `ci-quality-gate.yml` | fail 阻断合并 |
| Nightly | 全量回归与趋势监控 | `nfr-nightly.yml` + 回归作业 | 连续失败触发升级 |
| Weekly | 稳态验收与签收证据 | acceptance/external/nfr/observability/object/release + `frontend-weekly-regression.yml` | fail 禁止发布 |

## 2. 当前状态（已落地）

1. PR 已切换统一门禁：`run_fullstack_test_suite.py --strict`。
2. Nightly 已接入前端 E2E（Playwright）。
3. 连续失败升级策略已接入（`check_workflow_failure_streak.py` + 通知通道）。

## 3. 持续优化目标

1. 持续优化自动建单策略（labels/assignees/SLA 字段）。
2. 保持工单状态与报告联动（修复后自动回填 `recovery_report`）。
3. 持续提升覆盖率阈值与门禁质量。

## 4. 需改造工作流

1. `ci-quality-gate.yml`
2. `nfr-nightly.yml`（新增前端 E2E 步骤）
3. `frontend-weekly-regression.yml`

## 5. 验收标准

1. PR 上前端测试失败会阻断。
2. PR 同时产出统一 fullstack 报告（json+md）。
3. Nightly 自动产出前端 E2E 产物。
4. 连续失败达到阈值会触发升级通知。
5. 升级事件会自动触发缺陷工单创建或更新。
6. 发布前报告清单含前端测试结果。

## 6. 任务拆解入口

详见：`14_CI门禁改造任务拆解.md`
