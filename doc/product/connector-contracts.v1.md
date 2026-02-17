# 连接器合同（V1）：医疗器械变更影响分析 Copilot

本文件用于把“集成方式”从概念变成可开发/可验收的接口合同（Contract）。默认内网部署，支持复用客户既有RAG与文控/变更系统。

## 0. 原则（避免与客户主系统冲突）

- 本产品不是 System of Record：不替代客户 ERP/QMS/PLM/EDMS。
- 默认只写回“草稿”（Draft）或导出 payload；正式结论仍由客户系统审批签名。
- 权限前置过滤：连接器必须在检索前给出“允许访问的对象集合/过滤条件”，避免越权。
- 证据引用工程化：连接器返回的文档必须带 `doc_id/version/status`，并尽可能提供可回链 `anchor`。

## 1. 调用上下文（每个接口都要带）

建议所有连接器调用都携带以下上下文字段，便于审计/排障/回放：

- `tenant_id`
- `actor`：`actor_id`、`actor_type`（user/service）
- `roles`：用于权限判断与门禁（例如导出 full）
- `trace_id`：链路追踪
- `purpose`：`draft_generation / evidence_fetch / audit_export / writeback` 等

## 2. 接口清单（最小集）

### 2.1 GetChange

读取变更单（或其字段快照）。V1 允许客户字段不同，通过租户映射统一。

Request（示例）：

```json
{
  "tenant_id": "int-medical-demo",
  "trace_id": "t-001",
  "actor": { "actor_id": "u_qa_01", "actor_type": "user" },
  "change_id": "CHG-2026-0012"
}
```

Response（示例）：

```json
{
  "change_id": "CHG-2026-0012",
  "title": "Assembly torque parameter adjustment",
  "description": "Torque changed from 0.6Nm to 0.8Nm due to yield issue.",
  "reason": "Yield improvement",
  "changeType": "工艺变更",
  "severity": "high",
  "riskLevel": "medium",
  "productLines": ["Family-A"],
  "processTags": ["Assembly", "Final Inspection"],
  "suppliers": [],
  "softwareItems": [],
  "attachments": [{ "name": "chg_form.pdf", "uri": "edms://chg/CHG-2026-0012" }]
}
```

### 2.2 ListDocuments

按权限返回“可检索/可引用”的文档元数据列表（不返回正文）。用于权限前置过滤 + 召回候选池。

Request（示例）：

```json
{
  "tenant_id": "int-medical-demo",
  "trace_id": "t-002",
  "actor": { "actor_id": "u_qa_01", "actor_type": "user" },
  "query": "assembly torque",
  "filters": {
    "doc_types": ["SOP", "WI", "DHF", "DMR", "RECORD"],
    "status": ["effective"],
    "tags": { "process": ["Assembly"], "product": ["Family-A"] }
  },
  "limit": 50
}
```

Response（示例）：

```json
{
  "documents": [
    {
      "doc_id": "WI-Assembly-001",
      "title": "Assembly Work Instruction",
      "doc_type": "WI",
      "version": "v5.2",
      "status": "effective",
      "owner": "QA_DOC_CONTROL",
      "tags": { "process": ["Assembly"], "product": ["Family-A"] },
      "source_uri": "edms://doc/WI-Assembly-001?v=v5.2"
    }
  ],
  "next_page": null
}
```

### 2.3 GetDocument

拉取正文或“可引用片段”。建议支持按 `anchor`（页码/章节/段落ID/片段ID）返回，以降低外发风险与带宽。

Request（示例）：

```json
{
  "tenant_id": "int-medical-demo",
  "trace_id": "t-003",
  "actor": { "actor_id": "u_qa_01", "actor_type": "user" },
  "doc_id": "WI-Assembly-001",
  "version": "v5.2",
  "anchor": "3.2/Torque"
}
```

Response（示例）：

```json
{
  "doc_id": "WI-Assembly-001",
  "version": "v5.2",
  "status": "effective",
  "content": {
    "content_type": "text/plain",
    "excerpt": "Torque requirement: 0.6Nm +/- 0.1Nm ...",
    "anchor": "3.2/Torque"
  },
  "integrity": { "sha256": "sha256:..." }
}
```

### 2.4 WriteImpactDraft

写回影响分析草稿（Draft）。强烈建议只写回客户系统允许的“草稿字段”，并带上审计引用。

Request（示例，写回草稿）：

```json
{
  "tenant_id": "int-medical-demo",
  "trace_id": "t-004",
  "actor": { "actor_id": "u_qa_01", "actor_type": "user" },
  "change_id": "CHG-2026-0012",
  "payload": {
    "version": "v1",
    "change_id": "CHG-2026-0012",
    "generated_at": "2026-02-11T10:00:00Z",
    "status": "draft",
    "impacts": []
  },
  "writeback_policy": {
    "allow_overwrite": false,
    "mode": "draft_only"
  }
}
```

Response（示例）：

```json
{
  "ok": true,
  "writeback_id": "wb-001",
  "stored_at": "2026-02-11T10:06:00Z",
  "stored_uri": "qms://change/CHG-2026-0012/impact-draft/wb-001"
}
```

### 2.5 AuditLog

写入审计事件（必须）。建议遵循 `doc/product/schemas/audit-event.v1.json`。

Request（示例）：

```json
{
  "version": "v1",
  "ts": "2026-02-11T10:06:00Z",
  "event": "impact_draft_written",
  "actor": { "actor_id": "u_qa_01", "actor_type": "user" },
  "tenant_id": "int-medical-demo",
  "trace_id": "t-004",
  "subject": { "subject_type": "change", "subject_id": "CHG-2026-0012" },
  "payload": { "writeback_id": "wb-001", "content_mode": "metadata" }
}
```

Response（示例）：

```json
{ "ok": true }
```

## 3. 错误与重试（最小约定）

- `permission_denied`：权限不足（必须可审计）。
- `not_found`：对象不存在（doc_id/version/anchor）。
- `conflict`：写回冲突（例如已存在草稿且不允许覆盖）。
- `rate_limited`：限流（建议带 `retry_after_ms`）。
- `transient_error`：临时故障（可重试，需幂等键/trace_id）。

## 4. 文档分散在个人电脑的两种落地方式

- Edge Evidence：`ListDocuments/GetDocument` 在本机运行，只返回最小元数据/片段引用；中央仅聚合审计与草稿。
- Evidence Bundle：由用户导出/导入证据包（支持脱敏/仅元数据/原文）；适合PoC与跨电脑复现。

