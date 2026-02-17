# 测试方案（前后端分层）

版本：v1.0  
日期：2026-02-17  
适用项目：R&D Assistant MVP（Flask + React）

## 1. 目标

1. 验证前后端核心业务链路在功能、稳定性、性能、可观测性上满足 MVP 验收标准。
2. 建立可持续执行的测试体系：PR 门禁、Nightly 回归、Weekly 稳态与验收。
3. 产出可审计证据，支撑 Go/No-Go 决策。

## 2. 范围

1. 前端：角色化页面、核心交互流程、接口联动、异常态。
2. 后端：服务逻辑、API 契约、数据迁移、外部采集、评分闭环、NFR。
3. 非功能：性能、稳定性、成本、可观测性、对象存储、发布回滚。

## 3. 测试策略（分层 + 分频率）

1. 测试金字塔：单元测试 > 集成测试 > 端到端测试。
2. 左移策略：PR 阶段跑快速用例，Nightly 跑全量，Weekly 跑稳态与证据类用例。
3. 证据优先：每类测试均有固定 JSON 报告落盘路径。

## 4. 前端测试方案（React）

### 4.1 测试分层

1. 单元/组件测试：Vitest + React Testing Library。
2. 接口 Mock 测试：MSW（模拟成功、失败、超时、空数据）。
3. E2E 测试：Playwright（真实浏览器执行关键业务流程）。

### 4.2 核心前端用例

1. 角色切换：`rnd_manager/process_lead/committee/intel_analyst/product_owner` 视图与按钮权限正确。
2. 检索链路：查询 -> 结果展示 -> 证据覆盖字段渲染正确。
3. 评分链路：路线生成 -> 评分返回 -> 最佳路线与解释展示正确。
4. 评审链路：建议书生成 -> 编辑 -> 审批 -> 反馈提交闭环。
5. 周报链路：周报运行 -> 快照列表 -> 趋势图与异常状态渲染。
6. 异常链路：接口 4xx/5xx、超时、空结果时提示与重试行为。

### 4.3 前端质量门槛

1. 单元/组件测试通过率 100%。
2. 关键 E2E 场景通过率 100%。
3. 关键页面无阻塞性控制台错误。

## 5. 后端测试方案（Flask）

### 5.1 测试分层

1. 单元测试：service 层规则、边界、异常分支。
2. API 集成测试：路由、鉴权、参数校验、业务返回。
3. 契约测试：OpenAPI 字段级校验。
4. 数据迁移测试：Alembic upgrade/downgrade/current/history 冒烟。
5. 回归与验收测试：FR/NFR/Go-NoGo 全链路脚本。

### 5.2 核心后端用例

1. FR 链路：ingest -> query -> evidence -> score -> proposals -> feedback。
2. 权限链路：RBAC（合法角色放行、未知角色拒绝、关键接口收口）。
3. 外部采集：paper/patent/competitor/peer 增量采集、配额、重试、稳定性。
4. 专利情报：family/FTO/法律事件链提取与查询。
5. 可观测性：trace/span、指标导出、告警写入与查询。
6. 对象存储：S3/本地回退、版本记录、清单追踪。
7. 发布回滚：k8s deploy/rollback 证据可验证。

### 5.3 当前后端基线

1. 全量后端测试：`python -m pytest backend/tests -q`（当前基线 74 passed）。
2. 已有关键脚本：
- `backend/scripts/run_acceptance.py`
- `backend/scripts/run_regression_round.py`
- `backend/scripts/run_nfr_benchmark.py`
- `backend/scripts/run_nfr_steady_state.py`
- `backend/scripts/run_external_ingest.py`
- `backend/scripts/generate_external_stability_report.py`
- `backend/scripts/run_object_store_integration.py`
- `backend/scripts/run_observability_integration.py`
- `backend/scripts/verify_k8s_release_evidence.py`

## 6. 测试环境与数据

### 6.1 环境分层

1. 本地开发：快速调试与单元测试。
2. CI 环境：PR 门禁与自动回归。
3. 预生产环境：NFR、发布回滚、Go/No-Go 证据产出。

### 6.2 测试数据

1. 固定种子数据：`doc/spec/assets/kb_test_*`。
2. 外部采集策略：`backend/app/configs/external_ingest_policy.json`。
3. 验收数据集：`doc/spec/assets/kb_test_acceptance_dataset.json`。

## 7. 执行节奏（建议）

### 7.1 PR 门禁（每次提交）

1. 后端快速测试 + OpenAPI 契约测试。
2. 前端单元/组件测试。
3. 前端构建检查。

### 7.2 Nightly（每日）

1. 后端全量回归。
2. 前端 E2E 关键路径。
3. NFR 基础压测与趋势比对。

### 7.3 Weekly（每周）

1. 外部采集稳定性报告。
2. 可观测性集成报告。
3. 对象存储集成报告。
4. 稳态 NFR 报告。
5. Go/No-Go 证据更新。

## 8. CI/CD 对接

建议沿用现有工作流并明确输入输出：

1. `ci-quality-gate.yml`：PR 质量门禁。
2. `acceptance-weekly.yml`：验收报告。
3. `nfr-nightly.yml` / `nfr-preprod-weekly.yml`：NFR 报告。
4. `external-ingest-hourly.yml` / `external-ingest-stability-weekly.yml`：外部采集与稳定性。
5. `object-store-integration-weekly.yml`：对象存储验收。
6. `observability-integration-weekly.yml`：观测链路验收。
7. `release-k8s-preprod.yml`：发布/回滚证据。

## 9. 报告与归档规范

1. 统一落盘目录：`backend/data/reports/`。
2. 命名规则：`<模块>_<场景>_<YYYYMMDD_HHMMSS>.json`。
3. 每次发布至少包含：
- 验收报告（acceptance）
- Go/No-Go 报告（gonogo）
- NFR 报告（performance/stability）
- 可观测性、外部采集、对象存储报告
- 发布回滚证据报告（k8s evidence）

## 10. 通过标准（MVP）

1. 功能：FR 关键链路测试全部通过。
2. 非功能：NFR 指标满足 Spec 阈值。
3. 质量：PR 门禁、Nightly、Weekly 无阻断失败。
4. 证据：Go/No-Go 所需报告齐全、可追溯、可复现。

## 11. 实施建议

1. 第1周：补齐前端自动化测试框架（Vitest + RTL + Playwright）。
2. 第2周：接入 PR/Nightly 门禁并固化报告模板。
3. 第3周：完成预生产常态化周报与发布证据自动归档。
