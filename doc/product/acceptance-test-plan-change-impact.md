# 医疗器械变更影响分析 Copilot（MVP）验收测试计划

目标：把“能演示”落到“可验收”。本计划面向 QA/RA/IT 三方共同验收，默认内网部署、复用客户既有RAG/文控/变更系统。

## 1. 验收前置条件

- 已确定 Intended Use 与边界（非临床、非法律意见、系统非System of Record）。
- 已准备黄金集：30-100 条历史变更单样本（脱敏）+ QA 认可的关键影响项清单（基准答案）。
- 已准备受控文档最小元数据：`doc_id/version/status/doc_type/owner/anchor`（至少能回链到来源）。
- 已完成租户映射：字段/术语/角色/审批点/证据门禁（参见 `doc/product/schemas/tenant-mapping.v1.json`）。

## 2. 功能验收用例（最小集）

### 2.1 变更单读取与字段映射

- [ ] 能通过连接器读取 `GetChange(change_id)` 并映射到统一字段（标题/描述/原因/类型/严重度/范围/附件）。
- [ ] 缺关键字段时，输出 `needs_more_info`，且不输出强结论。

### 2.2 权限前置过滤与检索

- [ ] 不同角色/用户访问同一变更单时，允许检索的文档集合不同（以 `ListDocuments` 为准）。
- [ ] 越权率=0：不得在输出中引用用户无权访问的 `doc_id/version/anchor`。

### 2.3 证据门禁（无证据不结论）

- [ ] 规则模板中的 `evidence_requirements` 生效（`min_evidence_types/min_effective_evidence_count/require_anchor`）。
- [ ] 证据不足时：输出“信息不足/需补齐”，并在审计中记录原因。
- [ ] 作废/历史版本默认不用于结论；若策略允许使用，必须显式标注用途并留痕。

### 2.4 影响草稿输出（结构化协议）

- [ ] 输出符合 `doc/product/schemas/impact-analysis-draft.v1.json` 的最小字段集（`version/change_id/status/impacts/evidence`）。
- [ ] 每条 impact 都包含 `rationale/confidence/evidence`，且 evidence 可回链。

### 2.5 行动项与写回 payload

- [ ] 能从 impacts/GAP 生成任务清单（owner/status/审批点）。
- [ ] 导出 QMS 写回 payload 符合 `doc/product/schemas/qms-writeback-payload.v1.json`。
- [ ] 未签发状态：默认只能写回/导出“草稿态”；签发后才允许进入“交付/写回正式节点”（按客户策略）。

### 2.6 导出分级与交付件

- [ ] 支持 `redacted/metadata/full` 三档导出；full 必须角色门禁 + 二次确认。
- [ ] 支持导出 Audit Pack / Delivery Pack，且带完整性校验字段（hash/链）。
- [ ] 审计包/交付包能在另一台电脑验证完整性并阅读摘要信息（不要求原文外发）。

## 3. 非功能验收（必须量化）

### 3.1 性能

- [ ] P95 响应时延满足目标（由客户环境定，例如 < 8s）。
- [ ] 并发能力满足目标（由客户定，例如 10 并发生成草稿）。

### 3.2 可用性与可靠性

- [ ] 关键组件故障时有明确降级策略（例如检索不可用则输出“无法完成/需人工补充”）。
- [ ] 备份与恢复演练通过（元数据/配置/审计/索引策略至少有文档）。

### 3.3 安全与合规

- [ ] 日志脱敏策略通过评审；导出策略与权限策略通过安全部门评审。
- [ ] 审计事件格式可追溯（参见 `doc/product/schemas/audit-event.v1.json`）。

## 4. 验收交付物（客户最终拿到的材料）

- 验收报告：黄金集指标（漏项率/错引率/误报率/越权率/时延）+ 通过/未通过结论
- 配置包：租户映射 + 规则模板版本号
- 审计包/交付包样例（含校验说明）

