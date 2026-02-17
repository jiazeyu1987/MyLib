# 18 MVP收口实施报告

## 1. 文档信息
- 版本: v1.1
- 日期: 2026-02-17
- 目标: 对 `todolist.md` 剩余项进行一次性收口，形成可验证实现与产物闭环。

## 2. 收口完成项
1. 测试矩阵与按轮次回归报告
- 新增 `backend/scripts/run_regression_round.py`
- 新增 `backend/scripts/generate_test_matrix_report.py`
- 新增产物: `backend/data/reports/regression_*.json`、`backend/data/reports/test_matrix_*.json`

2. NFR-1/NFR-2 性能与稳定性
- 新增 `backend/scripts/run_nfr_benchmark.py`（并发压测 + P95 + strict门禁）
- 新增接口:
  - `GET /api/v1/metrics/nfr/performance`
  - `GET /api/v1/metrics/nfr/stability`

3. NFR-3 成本治理
- 新增 `backend/app/services/cost_governance_service.py`
- 新增配置: `backend/app/configs/cost_policy.json`
- 新增接口:
  - `GET /api/v1/metrics/cost/summary`
  - `GET /api/v1/metrics/cost/alerts`
- 新增降级策略: 查询接口根据预算状态自动收敛 `top_k/page_size`

4. NFR-4 可观测性
- 新增 `span_id`（响应头 `X-Span-Id` + 响应体字段）
- 新增 `backend/app/services/observability_service.py`
- 新增接口:
  - `GET /api/v1/metrics/observability/summary`
  - `GET /api/v1/metrics/observability/alerts`

5. 迁移体系与工程化
- 新增 Alembic:
  - `backend/alembic.ini`
  - `backend/alembic/env.py`
  - `backend/alembic/versions/20260217_0001_baseline_schema.py`
  - `backend/scripts/migrate.py`

6. 架构与部署对齐（MVP可切换）
- 新增 `infra/docker-compose.yml`（PostgreSQL/Qdrant/MinIO/RabbitMQ/Redis/Prometheus/Grafana）
- 新增 `infra/prometheus.yml`
- 新增 `backend/.env.example`

7. CI/CD门禁升级
- 更新 `ci-quality-gate.yml`（迁移冒烟 + 回归报告 + 矩阵报告 + NFR strict）
- 新增 `nfr-nightly.yml`
- 新增 `release-mvp.yml`

8. 前端产品化补齐
- `frontend/src/App.jsx` 重构为角色化多视图:
  - 研发控制台
  - 评审工作流
  - 项目看板
  - 周报专题
  - 运维观测

## 3. 契约与验证
1. OpenAPI 升级至 `1.4.0`，新增上述接口与 schema。
2. 后端测试通过: `41 passed`（`backend/data/reports/regression_round_local_closeout_v5.json`）。
3. 前端构建通过: `vite build`。

## 4. 第二轮收口补充（2026-02-17）
1. 新增 `backend/scripts/backfill_observability_history.py`，用于月度稳定性窗口证据回放。
2. 新增 `backend/scripts/run_nfr_external_profile.py`，以 `transport=http` 启动独立进程执行NFR并导出月报。
3. `backend/scripts/run_nfr_benchmark.py` 增强:
   - 支持 `--observed-performance-days`
   - 支持 `--observed-stability-days`
   - HTTP 提案请求补充 `Idempotency-Key`
4. 新增收口证据:
   - `backend/data/reports/nfr_preprod_external_v4.json`
   - `backend/data/reports/nfr_environment_preprod_external_v4.json`
   - `backend/data/reports/stability_monthly_preprod_external_v4.json`
   - `backend/data/reports/acceptance_preprod_external_v4.json`
   - `backend/data/reports/baseline_20260217_preprod_external_v1.json`
   - `backend/data/reports/gonogo_preprod_external_v4.json`
   - `backend/data/reports/quality_gate_local_closeout_v5.json`

## 5. 后续建议（非阻塞）
1. 将成本告警和观测告警对接企业通知渠道（邮件/IM）。
2. 将 Alembic 迁移在预发环境执行一次全链路演练并记录回滚耗时。
3. 将 NFR benchmark 阈值与真实业务压测样本持续校准。
