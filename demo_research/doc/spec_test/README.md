# spec_test 文档索引（编码就绪版）

版本：v1.7  
更新日期：2026-02-18  
来源：`doc/prd/PRD_测试方案_前后端.md`

## 1. 文档目标

1. 将测试 PRD 拆解为可执行测试规格。
2. 提供编码级落地任务，确保团队可直接开工。
3. 建立可复核证据链，支撑 Go/No-Go 决策。

## 2. 文档结构

1. `00_测试需求追踪矩阵.md`
2. `01_测试目标与范围.md`
3. `02_测试策略与分层.md`
4. `03_前端测试规格.md`
5. `04_后端测试规格.md`
6. `05_非功能测试规格_NFR.md`
7. `06_测试环境与数据管理.md`
8. `07_CI_CD与执行节奏.md`
9. `08_测试报告与归档规范.md`
10. `09_验收与Go_NoGo标准.md`
11. `10_实施计划与里程碑.md`
12. `11_开发前差距与编码入口.md`
13. `12_前端测试开发任务拆解.md`
14. `13_后端测试开发任务拆解.md`
15. `14_CI门禁改造任务拆解.md`
16. `15_编码启动检查清单_DoR.md`
17. `16_一键测试与故障定位.md`
18. `17_Sprint执行看板_按人按天.md`
19. `18_执行日报模板.md`
20. `19_阻塞与故障复盘模板.md`
21. `assets/workflow_runs_sample.json`
22. `examples/日报_2026-02-18_样例.md`
23. `examples/复盘_INC-20260218-001_样例.md`

## 3. 建议阅读顺序

1. `11` -> `15`：确认当前差距与开工条件。
2. `12`、`13`、`14`、`17`：按任务拆解与看板开始编码。
3. `18`、`19`：用于每日执行记录与故障复盘沉淀。
4. `03`、`04`、`05`：实现时对照规格与阈值。
5. `07`、`08`、`09`：接入门禁并输出验收证据。
6. `16`：执行一键前后端测试并产出可读报告/诊断。
7. 参考 `examples/` 中样例快速生成日报与复盘文档。

## 4. 一键测试入口

本地一条命令：

```bash
python backend/scripts/run_fullstack_test_suite.py
```

每日执行汇总（可选）：

```bash
python backend/scripts/generate_daily_execution_digest.py --date YYYY-MM-DD
```

默认产物：

1. `backend/data/reports/fullstack_test_report_<timestamp>.json`
2. `backend/data/reports/fullstack_test_report_<timestamp>.md`
3. `backend/data/reports/test_failure_diagnosis_<timestamp>.md`（可通过 `diagnose_test_failures.py` 生成）
4. `backend/data/reports/daily/daily_execution_digest_<YYYY-MM-DD>.json/.md`

当前参考基线：

1. 后端回归：`python -m pytest backend/tests -q`（87 passed）
2. 一键前后端：`backend/data/reports/fullstack_test_report_20260218_001735.json`（`tests=89`, `overall_status=pass`）

## 5. 维护规则

1. 与 `doc/spec/*` 指标冲突时，以 `doc/spec/*` 为准。
2. 每次流水线策略变更，必须同步 `07`、`14`、`15`。
3. 每次验收口径变更，必须同步 `00`、`09`。
