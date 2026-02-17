# 17 Sprint 执行看板（按人按天）

更新时间：2026-02-18

## 0. 团队映射（开工前5分钟填完）

| 角色 | 人员 | 备份人 |
|---|---|---|
| FE Owner | TBD | TBD |
| BE Owner | TBD | TBD |
| QA Owner | TBD | TBD |
| SRE Owner | TBD | TBD |
| PM Owner | TBD | TBD |

## 1. 使用说明

1. 每天站会前更新状态：`todo/in_progress/done/blocked`。
2. 每个任务必须附当日证据路径（报告或日志）。
3. `blocked` 必须写明阻塞原因与解除条件。
4. 每日收工前更新“当日指标”，用于次日风险判断。
5. 每日收工后按 `18_执行日报模板.md` 产出日报；发生阻塞时补 `19_阻塞与故障复盘模板.md`。

## 1.1 状态定义（统一口径）

1. `todo`：未开始。
2. `in_progress`：已开始但尚未通过验收命令。
3. `done`：验收命令通过且证据已落盘。
4. `blocked`：受依赖阻塞，24h 内无法自行解除。

## 2. Day 1

| 责任人 | 任务ID | 任务 | 状态 | 当日验收命令 | 证据路径 |
|---|---|---|---|---|---|
| FE | FE-D1-01 | 补角色与流程单测（FE-TASK-004） | todo | `cd frontend && npm run test:ci` | `backend/data/reports/frontend_junit.xml` |
| BE | BE-D1-01 | 契约与关键接口回归 | todo | `python -m pytest backend/tests/test_openapi_contract.py -q` | `backend/data/reports/` |
| QA | QA-D1-01 | 用例抽检与失败分类口径确认 | todo | `python backend/scripts/run_fullstack_test_suite.py --frontend-install never` | `backend/data/reports/fullstack_test_report_*.json` |

当日指标：

1. 前端单测通过率 `=100%`。
2. 后端契约与关键接口通过率 `=100%`。

## 3. Day 2

| 责任人 | 任务ID | 任务 | 状态 | 当日验收命令 | 证据路径 |
|---|---|---|---|---|---|
| FE | FE-D2-01 | 接入 MSW 场景 mock（FE-TASK-005） | todo | `cd frontend && npm run test:ci` | `backend/data/reports/frontend_junit.xml` |
| BE | BE-D2-01 | 迁移冒烟（upgrade/downgrade） | todo | `cd backend && python scripts/migrate.py upgrade --revision head` | 终端日志 + `backend/data/reports/` |
| SRE | SRE-D2-01 | CI 依赖服务健康检查 | todo | `docker ps` / CI workflow run | CI run artifacts |

当日指标：

1. 迁移冒烟成功率 `=100%`。
2. CI 依赖服务健康检查全部通过。

## 4. Day 3

| 责任人 | 任务ID | 任务 | 状态 | 当日验收命令 | 证据路径 |
|---|---|---|---|---|---|
| FE | FE-D3-01 | 扩展 Playwright 业务 E2E | todo | `cd frontend && npm run test:e2e:ci` | `backend/data/reports/frontend_e2e_junit.xml` |
| BE | BE-D3-01 | 验收+回归+矩阵报告归档 | todo | `cd backend && python scripts/run_acceptance.py --strict --output data/reports/acceptance_local_latest.json` | `backend/data/reports/acceptance_local_latest.json` |
| QA | QA-D3-01 | 对照追踪矩阵复核报告齐套性 | todo | `cd backend && python scripts/generate_test_matrix_report.py --round-id local-latest --output data/reports/test_matrix_local_latest.json` | `backend/data/reports/test_matrix_local_latest.json` |

当日指标：

1. E2E 冒烟通过率 `=100%`。
2. 验收/回归/矩阵三类报告齐套。

## 5. Day 4

| 责任人 | 任务ID | 任务 | 状态 | 当日验收命令 | 证据路径 |
|---|---|---|---|---|---|
| FE | FE-D4-01 | 覆盖率阈值复核 | todo | `cd frontend && npm run test:coverage` | `frontend/coverage/coverage-summary.json` |
| BE | BE-D4-01 | NFR 基线复测 | todo | `cd backend && python scripts/run_nfr_benchmark.py --strict --output data/reports/nfr_local_latest.json` | `backend/data/reports/nfr_local_latest.json` |
| SRE | SRE-D4-01 | Nightly/Weekly 门禁链路抽检 | todo | workflow 手工触发 + 检查 artifacts | `.github/workflows/*` 产物 |

当日指标：

1. 覆盖率阈值全部达标。
2. NFR 报告 `overall_status=pass`。

## 6. Day 5

| 责任人 | 任务ID | 任务 | 状态 | 当日验收命令 | 证据路径 |
|---|---|---|---|---|---|
| FE/BE | FB-D5-01 | 一键前后端总回归 | todo | `python backend/scripts/run_fullstack_test_suite.py --strict --frontend-install never` | `backend/data/reports/fullstack_test_report_*.json` |
| QA | QA-D5-01 | 失败定位报告与缺陷归档 | todo | `python backend/scripts/diagnose_test_failures.py --report backend/data/reports/fullstack_test_report_*.json` | `backend/data/reports/test_failure_diagnosis_*.md` |
| PM | PM-D5-01 | Go/No-Go 评审与结论归档 | todo | `cd backend && python scripts/run_go_no_go.py --report-id sprint-check --window-days 90 --hard-gate-ok --signoff "business_owner=1,rnd_owner=1,process_owner=1" --output data/reports/go_no_go_sprint_check.json` | `backend/data/reports/go_no_go_sprint_check.json` |

当日指标：

1. fullstack 报告 `overall_status=pass`。
2. Go/No-Go 结论可复核且证据可追溯。

## 7. 阻塞管理

| 阻塞ID | 日期 | 责任人 | 阻塞描述 | 影响范围 | 解除条件 | 状态 |
|---|---|---|---|---|---|---|
| BLK-001 |  |  |  |  |  | open |

## 8. 关闭标准

1. Day1~Day5 任务状态全部为 `done` 或有正式豁免记录。
2. 阻断缺陷为 0，或有经审批的风险接受记录。
3. 核心报告齐全并可追溯（验收/回归/NFR/fullstack/go-no-go）。

## 9. 一键命令速查（值班可直接执行）

1. 一键前后端：`python backend/scripts/run_fullstack_test_suite.py --strict --frontend-install never`
2. 失败诊断：`python backend/scripts/diagnose_test_failures.py --report backend/data/reports/fullstack_test_report_*.json`
3. 验收：`cd backend && python scripts/run_acceptance.py --strict --output data/reports/acceptance_local_latest.json`
4. 回归：`cd backend && python scripts/run_regression_round.py --strict --output data/reports/regression_local_latest.json`
5. 矩阵：`cd backend && python scripts/generate_test_matrix_report.py --round-id local-latest --output data/reports/test_matrix_local_latest.json`
6. NFR：`cd backend && python scripts/run_nfr_benchmark.py --strict --output data/reports/nfr_local_latest.json`
7. 日报汇总：`python backend/scripts/generate_daily_execution_digest.py --date YYYY-MM-DD`
