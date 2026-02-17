# MVP 架构与数据流：医疗器械变更影响分析 Copilot

目的：给客户 IT/安全/质量一个“系统长什么样”的统一认知，便于评审、选型与实施拆分。

## 1. 组件划分（最小可交付）

- Web UI
  - 变更单选择/展示
  - 草稿生成结果展示（影响项、证据引用、行动项）
  - 签发门禁与导出（Audit Pack / Delivery Pack / QMS payload）
- API 服务（内网）
  - 身份与鉴权、租户隔离
  - 规则与门禁执行（含 `evidence_requirements`）
  - 审计事件写入与审计包生成（含完整性校验）
  - 连接器编排（对接变更系统/EDMS/检索服务）
- 连接器（Adapter）
  - 变更系统连接器（`GetChange/ListChanges`）
  - 文控/EDMS 连接器（`ListDocuments/GetDocument`）
  - 可选：QMS 写回连接器（`WriteImpactDraft`，默认草稿态）
- 检索/RAG（可复用客户现有）
  - 关键词检索 + 向量检索 + 重排（实现可替换）
  - 必须支持“权限前置过滤”
- 存储（最小）
  - 元数据与配置库（租户映射、规则版本、导出策略、用户角色）
  - 审计库（事件、链、导出记录）
  - 可选对象存储（若客户允许集中存放证据包或片段）

## 2. 两种证据落地模式（与“文档在个人电脑”兼容）

- 模式A：Edge Evidence（推荐用于“证据不出电脑”）
  - 每台电脑有本机连接器/索引器，只暴露最小元数据与可引用片段
  - 中央 API 仅聚合审计与草稿，不必集中存证据原文
- 模式B：Evidence Bundle（推荐用于 PoC/跨电脑复现）
  - 用户导出证据包（`redacted/metadata/full`）并导入到审阅环境
  - 便于演示、交付与复现，不要求改客户现有文控体系

## 3. 典型数据流（顺序）

### 3.1 生成草稿（Draft Generation）

1. UI 发起生成请求（携带 `tenant_id/actor/roles/trace_id`）。
2. API 调用 `GetChange(change_id)` 获取变更单字段快照。
3. API 通过租户映射统一字段与术语（`tenant-mapping.v1`）。
4. API 调用 `ListDocuments` 获取可访问候选集合（权限前置过滤）。
5. API 调用检索/RAG 获取证据片段候选（按 `doc_id/version/anchor`）。
6. API 执行规则模板与 `evidence_requirements` 门禁。
7. API 输出 `impact-analysis-draft.v1` 草稿与 `needs_more_info`。
8. API 写入审计事件（`audit-event.v1`）。

### 3.2 人审签发（Signing Gate）

1. UI 展示草稿与证据引用，人工核对与补充。
2. 授权角色执行签发（签发事件写审计）。
3. API 标记草稿为 signed，并记录签发人/时间/角色。

### 3.3 导出与写回（Exports / Writeback）

- 导出
  - Audit Pack：用于审计留存（带 hash/链、导出分级策略）
  - Delivery Pack：用于跨部门/客户 PoC 交付（单文件）
  - QMS payload：用于客户系统写回（默认 draft）
- 写回
  - 默认只写回草稿字段（避免与客户主系统冲突）
  - 若客户要求自动写回/派单，必须放在签发门禁之后，并可配置关闭

## 4. 最小验收点（架构相关）

- 权限前置过滤真实生效（越权率=0）。
- 规则/映射/索引版本可追溯并进入审计包。
- 导出分级与 full 门禁可被安全部门勾选验收。

