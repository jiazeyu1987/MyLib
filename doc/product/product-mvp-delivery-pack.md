# 产品级交付（MVP）清单：医疗器械变更影响分析 / 法规符合性审阅

这份清单把“PoC能演示”升级为“可以交付上线、可验收、可运维”。默认部署在客户内网，支持本地大模型与既有RAG体系。

## 1. 交付边界（必须写进合同/说明书）

- Intended Use：仅用于医疗器械企业的 QMS/RA 流程辅助（证据引用、草稿生成、任务闭环建议、审计留存）。
- 明确不做：诊断/治疗/临床决策支持；不输出法律意见；不替代客户系统的最终审批签名与记录控制。
- 结论门禁：任何“结论/建议动作/写回”必须有证据引用；必须经过授权角色的人审签发。

## 2. 部署与运行（内网交付最小要求）

- 形态：单机版（PoC/MVP）+ 可选集群版（并发/高可用）。
- 运行组件（最小集合）：
  - Web UI（浏览器端）
  - API 服务（鉴权、租户隔离、审计、导出、连接器编排）
  - 文档元数据存储（关系库）
  - 向量库/检索服务（可复用客户现有RAG）
  - 对象存储/文件存储（可选；若证据不集中则以“证据包”交换为主）
- 离线安装：提供离线安装包与依赖镜像；升级/回滚脚本；配置备份与恢复。

## 3. 安全与合规（采购硬门槛）

- 多租户隔离：租户级数据、索引、审计、导出策略隔离（至少逻辑隔离，优选物理隔离）。
- 权限前置过滤：先过滤“允许的 doc_id/record_id”，再检索/重排/生成（越权率必须为0）。
- 导出分级：`redacted/metadata/full` 三档；full 必须角色门禁 + 二次确认 + 审计留痕。
- 审计不可抵赖：审计链hash/WORM/签名链三选一；支持一键导出审计包用于第三方审计。

## 4. 证据工程化（让质量部“可核对”）

- 证据引用格式：`doc_id@version(status) + anchor`（章节/页码/段落ID/片段ID）。
- 证据可用性校验：版本状态（effective/draft/obsolete）、锚点存在性、权限、完整性hash。
- “无证据不结论”策略可配置并可回放：例如按规则模板声明 `min_evidence_types/min_effective_evidence_count/require_anchor`。

## 5. 连接器与适配（不改客户体系）

- 连接器最小接口（建议与现有系统解耦）：
  - `GetChange(change_id)` / `ListChanges(query)`
  - `ListDocuments(user, query, filters)` / `GetDocument(doc_id, version, anchor?)`
  - `WriteImpactDraft(change_id, payload)`（写回草稿；正式写回需签发态）
  - `AuditLog(event)`（必须）
- 适配策略：
  - 先做“导出payload/CSV”交付，客户按自身系统回填。
  - 后做“写回连接器”（只写草稿字段，避免和客户主系统冲突）。

## 6. 产品化配置（多公司可复制）

- 租户映射：字段/术语/角色/审批点/证据类型映射，支持导入/导出/版本化/回滚。
- 规则模板：影响规则或审阅规则版本化；每次运行记录“规则版本号”并纳入审计包。
- 配置验证：提供“回放/沙盒”，导入历史样本即可验证映射与规则是否正确。

## 7. 评测与验收（从“看起来不错”到“可验收”）

- 黄金集：客户历史样本 + QA认可的关键影响项/关键条款清单。
- 指标（最小）：
  - 漏项率（召回率）
  - 错引率（引用正确率）
  - 越权率（必须为0）
  - 误报率（可接受阈值由QA/RA定）
  - 时延与吞吐（P95）
  - 审计完整率（必须100%）
- 回归：模型/提示词/规则/索引任何变更都必须可回放对比并可回滚。

## 8. 运维与支持（能交付、能升级、能排障）

- 健康检查：API/检索/存储/模型依赖的健康探针。
- 指标监控：请求量、时延、错误率、检索命中率、导出次数、签发次数。
- 备份恢复：元数据、配置、审计、索引的备份策略与恢复演练清单。
- 日志策略：敏感字段脱敏；可配置保留周期；支持按审计事件检索。

## 9. 最小交付物列表（客户拿到手上能验收）

- 安装包/镜像 + 离线部署说明 + 升级/回滚脚本
- 配置模板：租户映射schema与示例
- 连接器规范：接口定义 + 示例适配器
- PoC/MVP验收清单与KPI口径
- 审计包/交付包格式说明与校验方法
- 演示脚本与培训材料（QA/RA/工程/IT）
- 连接器接口合同（给客户IT/集成方）：`doc/product/connector-contracts.v1.md`
- 验收测试计划（建议随交付）：`doc/product/acceptance-test-plan-change-impact.md`
- 安全与隐私检查清单（建议随交付）：`doc/product/security-privacy-checklist.md`
- 黄金集回放评测规范（建议随交付）：`doc/product/evaluation-playback-spec.md`
- MVP 架构与数据流（建议随交付）：`doc/product/mvp-architecture-change-impact.md`
- 角色与权限矩阵（建议随交付）：`doc/product/roles-permissions-matrix.md`

建议随交付一起提供“协议文件”（方便客户IT/质量/审计部门验收）：

- `doc/product/schemas/tenant-mapping.v1.json`
- `doc/product/schemas/impact-analysis-draft.v1.json`
- `doc/product/schemas/audit-event.v1.json`
- `doc/product/schemas/qms-writeback-payload.v1.json`
- `doc/product/schemas/audit-pack.v1.json`
- `doc/product/schemas/delivery-pack.v1.json`
