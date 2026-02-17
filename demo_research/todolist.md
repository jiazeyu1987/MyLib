# 当前 MVP 与 Spec 的差距清单（2026-02-17）

比对基线：`doc/spec/*`
验证基线：`python -m pytest backend/tests -q => 87 passed`

## 结论

- [x] 当前 MVP 与 Spec（MVP范围）相比，**无剩余未闭环差距**。

## 对照结果（已闭环）

- [x] FR-1 ~ FR-7：已具备功能与验收证据（含验收/回归/Go-NoGo报告）。
- [x] NFR-1 ~ NFR-5：已具备性能、稳定性、成本、可观测性、可扩展性证据。
- [x] 外部资料能力（采集/清洗/检索/证据/趋势）与“定时+定量”获取已闭环。
- [x] 工程化基线：PostgreSQL + Qdrant + MinIO + 迁移 + CI 门禁已落地。
- [x] K8s 发布链路：已完成**非 dry-run** 真实发布与回滚证据。

## 关键证据

- [x] 验收报告：`backend/data/reports/acceptance_preprod_external_v4.json`
- [x] Go/No-Go：`backend/data/reports/gonogo_preprod_external_v4.json`
- [x] NFR 30天窗口：`backend/data/reports/nfr_preprod_external_v4.json`
- [x] 月度稳定性：`backend/data/reports/stability_monthly_preprod_external_v4.json`
- [x] Baseline 冻结：`backend/data/reports/baseline_20260217_preprod_external_v1.json`
- [x] K8s 真实发布/回滚证据：`backend/data/reports/k8s_release_evidence_real_20260217_200604.json`
- [x] 外部采集稳定性：`backend/data/reports/external_stability_20260217_191242.json`
- [x] 对象存储集成：`backend/data/reports/object_store_integration_20260217_191308.json`
- [x] 可观测性联调：`backend/data/reports/observability_integration_20260217_191308.json`

## 说明

- [x] `todolist.md` 已重建（原文件为空），当前用于记录“差距清单”。

## 测试体系增强进展（2026-02-17）

- [x] 已新增一键前后端测试编排脚本：`backend/scripts/run_fullstack_test_suite.py`
- [x] 已实现“失败不中断后续测试”与统一报告输出（json/md/junit/log）。
- [x] 已新增失败定位脚本：`backend/scripts/diagnose_test_failures.py`（可给出候选文件与修复建议）。
- [x] 已新增失败注入演练脚本：`backend/scripts/run_test_failure_drill.py`（自动注入失败、验证不中断、自动清理）。
- [x] 已产出演练报告：`backend/data/reports/test_failure_drill_20260217_232143.json`
- [x] 已完成恢复验证报告：`backend/data/reports/fullstack_test_report_20260217_234110.json`（`overall_status=pass`）
- [x] 已接入 Nightly 前端 E2E（Playwright）：`.github/workflows/nfr-nightly.yml`
- [x] 已接入连续失败升级策略：`backend/scripts/check_workflow_failure_streak.py` + CI/Nightly `always()` 步骤
- [x] 已新增失败升级脚本回归测试：`backend/tests/test_workflow_failure_streak_script.py`
- [x] 已接入缺陷系统自动建单策略：`backend/app/configs/defect_triage_policy.json`（GitHub Issue upsert）
- [x] 已接入 Weekly 前端回归工作流：`.github/workflows/frontend-weekly-regression.yml`
- [x] 最新一键回归报告：`backend/data/reports/fullstack_test_report_20260218_001735.json`（`tests=89, overall_status=pass`）

## 持续优化项（测试域）

- [x] 失败升级通知与缺陷系统联动（自动建单/责任人指派）已落地（GitHub Issue upsert + assignee policy）。
- [x] 当前测试域剩余项已清零（进入持续优化阶段）。
- [x] 责任人策略已支持“团队真实账号注入”：
  - CI/Nightly/Weekly 工作流支持 `DEFECT_TRIAGE_DEFAULT_ASSIGNEES` 与工作流级覆盖（`DEFECT_TRIAGE_ASSIGNEES_*`）。
  - 默认回退为 `github.actor`，并保留 `defect_triage_policy.json` 的 `assignee_map/default_assignees` 作为静态兜底。
- [x] 覆盖率阈值门禁已落地（Vitest coverage + CI 阈值阻断）。
  - 前端命令：`npm run test:coverage`
  - 阈值配置：`frontend/vite.config.js`（`statements>=30, branches>=25, functions>=20, lines>=30`）
  - CI 门禁：`.github/workflows/ci-quality-gate.yml`（失败即阻断）
- [x] 工单关闭自动回填复测链接已落地。
  - 恢复关闭评论写入 `recovery_report`（URL 时为可点击链接）
  - 工作流已将 `report_ref` 统一为 `actions/runs/<run_id>#artifacts` 链接
- [x] Sprint 执行看板已落地（按人按天 + 验收命令 + 证据路径 + 阻塞管理）。
  - 文档：`doc/spec_test/17_Sprint执行看板_按人按天.md`
  - 联动：`doc/spec_test/13_后端测试开发任务拆解.md`、`doc/spec_test/10_实施计划与里程碑.md`
- [x] 日报与故障复盘模板已落地（执行运营闭环）。
  - 日报模板：`doc/spec_test/18_执行日报模板.md`
  - 复盘模板：`doc/spec_test/19_阻塞与故障复盘模板.md`
  - 归档规范：`doc/spec_test/08_测试报告与归档规范.md` 已补充 daily/postmortem 归档要求
- [x] 日报/复盘样例已落地（可复制即用）。
  - `doc/spec_test/examples/日报_2026-02-18_样例.md`
  - `doc/spec_test/examples/复盘_INC-20260218-001_样例.md`
  - 归档目录占位：`backend/data/reports/daily/.gitkeep`、`backend/data/reports/postmortem/.gitkeep`
- [x] 每日执行自动汇总脚本已落地（JSON + Markdown）。
  - 脚本：`backend/scripts/generate_daily_execution_digest.py`
  - 测试：`backend/tests/test_daily_execution_digest_script.py`（2 passed）
  - 实际产物：`backend/data/reports/daily/daily_execution_digest_2026-02-18.json`、`backend/data/reports/daily/daily_execution_digest_2026-02-18.md`
