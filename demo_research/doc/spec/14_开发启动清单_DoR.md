# 14 开发启动清单（DoR）

## 1. 文档信息
- 文档版本: v1.0
- 创建日期: 2026-02-16
- 来源: `doc/spec/README.md`、`doc/spec/12_MVP开发任务拆解与排期.md`
- 目标: 定义“可以开始开发MVP”的准入标准。

## 2. 开工前DoR清单

### 2.1 需求与范围
- [x] PRD与Spec版本冻结。
- [x] MVP范围已确认（1条产品线，10+候选方向）。
- [x] Out-of-Scope已明确并对齐。

### 2.2 架构与接口
- [x] `11_技术架构与部署设计.md` 架构评审通过。
- [x] `06_接口与集成规格.md` 评审通过。
- [x] `doc/spec/assets/openapi_mvp.yaml` 已评审并冻结v1。
- [x] `13_数据库与索引DDL草案.md` 已评审并可执行。

### 2.3 测试与验收
- [x] `00_需求追踪矩阵.md` 完整。
- [x] `10_测试用例清单.md` 可执行且覆盖P0需求。
- [x] `08_测试验收与Go_NoGo.md` KPI口径冻结。

### 2.4 工程与环境
- [x] 开发/测试环境可用。
- [x] CI基础门禁可用（lint/unit test）。
- [x] 日志、指标、trace链路可用。

### 2.5 团队与管理
- [x] 角色与RACI确认。
- [x] Sprint 0任务已分配。
- [x] 风险台账Owner确认。

## 3. 开发完成DoD（MVP）
1. FR-1~FR-7核心链路可用。
2. NFR关键指标达到阈值（见`04_非功能需求规格_NFR.md`）。
3. 测试用例通过率满足要求（见`10_测试用例清单.md`）。
4. Go/No-Go评审可执行且证据齐全。

## 4. CI质量门禁（最小集）
1. 代码静态检查通过。
2. 单元测试通过率 >= 90%。
3. 契约测试通过率 = 100%。
4. P0缺陷数 = 0。

## 5. 当前状态评估（文档侧）
- 需求规格: 已就绪。
- 架构规格: 已就绪。
- 接口契约: 已就绪（含OpenAPI）。
- 测试规格: 已就绪。
- 开发排期: 已就绪。

结论: 文档层面已满足MVP开工条件，可进入Sprint 0。

## 6. 执行证据（2026-02-17）
1. 回归与矩阵: `backend/data/reports/regression_round_local_closeout_v5.json`、`backend/data/reports/test_matrix_local-closeout-v5.json`
2. 质量门禁: `backend/data/reports/quality_gate_local_closeout_v5.json`
3. 验收与Go/No-Go: `backend/data/reports/acceptance_preprod_external_v4.json`、`backend/data/reports/gonogo_preprod_external_v4.json`
