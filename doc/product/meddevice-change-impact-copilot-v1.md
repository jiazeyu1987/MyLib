# 医疗器械变更影响分析 Copilot（V1 讨论稿）

面向：质量(QA)、法规(RA)、研发/工艺、生产、审计团队  
目标：在不触及诊疗/临床决策的前提下，把“变更影响分析”标准化、可追溯、可审计，并可配置适配不同公司的既有体系。

## 1. 产品定位与边界

- 产品定位：面向医疗器械企业的 QMS/RA 工作流 AI 助手，聚焦“变更影响分析、取证、闭环任务生成”。
- 明确不做：诊断建议、治疗方案、临床决策支持、患者个体化推荐。
- 合规原则：任何结论必须给出证据引用（受控文件/记录/条款），并且强制人审签发后才能进入正式流程节点。

## 2. V1 解决的核心问题

- 变更单提交后，快速列出“受影响的受控文件/记录/验证/注册/培训/供应链”清单。
- 给出“为什么受影响”的条款或内部文件依据（可点击回链到具体版本与定位）。
- 生成“闭环任务清单”（谁做、做什么、需要哪些审批点），减少漏项与口径不一致。

## 3. 目标用户与典型场景

- QA：变更评审、影响分析、CAPA 触发判断、审核取证。
- RA：注册影响判断、技术文件更新清单、对外变更沟通材料准备。
- 研发/工艺/生产：变更涉及的验证/确认/工艺文件/作业指导书更新。
- 审计与管理：抽查“为何这么判定”的证据链是否完整一致。

日常使用例子（便于质量部快速理解“不是聊天，是流程助手”）：

- 例1（QA）：输入“更换关键供应商原材料规格”，输出受影响SOP/WI清单 + 来料检验调整建议 + 需要补齐的记录模板。
- 例2（工程）：输入“装配扭矩参数调整”，输出再验证触发条款引用 + 需要更新的工艺文件与关键控制点。
- 例3（RA）：输入“标签/说明书变更”，输出技术文件更新清单与待确认问题（不直接给申报结论）。
- 例4（QA）：输入“测试方法变更”，输出检验规程/方法验证/培训记录的闭环任务清单。
- 例5（审计）：抽查任一影响项，系统展示 doc_id@version + anchor 的证据回链与签发记录。
- 例6（跨公司交付）：导入租户映射后，同一套核心引擎在另一家公司按其文档类型/审批点输出一致结构的草稿。

## 4. 输入与输出（标准化协议）

### 4.1 输入（Change）

- 变更单字段（最小集）：变更标题、变更描述、变更原因、变更类型、适用产品/项目、适用过程、影响范围、紧急度、附件列表、发起人、发起部门。
- 可选字段：涉及物料/供应商、涉及设备/工装、涉及软件/固件、涉及灭菌/包装标签、是否客户投诉相关、是否不良事件相关。

### 4.2 输出（Impact Analysis Draft）

- 输出对象：一份“影响分析草稿（Draft）”，以结构化清单表达，便于审计与写回。
- 影响类别（建议最小集）：
  - `Documents`：SOP、WI、模板、记录表单、DHF/DMR/技术文件、检验规程等。
  - `Records`：需补做/补填记录类型与样式。
  - `Verification/Validation`：需补做验证/确认/再验证条目与依据。
  - `Training`：需培训对象与培训记录要求。
  - `RA/Submission`：注册资料/技术文件更新清单与对外动作建议（结论需RA确认）。
  - `Suppliers`：供应商变更评审/再评价/来料检验调整等（如适用）。
- 每一条影响项必须包含（可审计字段）：
  - `evidence`：引用到受控文件或记录（`doc_id`、`version`、`status`、`anchor`/定位信息）。
  - `rationale`：一句话解释为什么受影响（必须可被证据支撑）。
  - `confidence`：低/中/高（低置信时必须输出“信息不足/需补充”）。
  - `owner_suggestion`：建议责任角色（可映射到客户组织）。
  - `approval_gate`：需要的审批点（可配置）。
- 输出状态：草稿，仅供评审；必须由授权角色“人审签发”后才能写回为“正式影响分析结论/流程节点结果”。

### 4.3 输出示例（Impact Analysis Draft，片段）

示例用于对齐“输出长什么样”，不是固定字段；实际可按租户映射与客户字段习惯调整。
Schema：`doc/product/schemas/impact-analysis-draft.v1.json`，示例文件：`doc/product/examples/impact-analysis-draft.example.json`。

```json
{
  "version": "v1",
  "change_id": "CHG-2026-0012",
  "generated_at": "2026-02-11T10:00:00Z",
  "status": "draft",
  "summary": {
    "risk_level": "medium",
    "impact_counts": { "documents": 3, "verification_validation": 2, "training": 1 }
  },
  "impacts": [
    {
      "category": "Documents",
      "item": "WI-Assembly-001",
      "rationale": "变更涉及装配扭矩参数，需同步更新装配作业指导书与检验要点。",
      "confidence": "high",
      "evidence": [
        { "doc_id": "WI-Assembly-001", "version": "v5.2", "status": "effective", "anchor": "3.2/扭矩" },
        { "doc_id": "SOP-DocControl-002", "version": "v3.0", "status": "effective", "anchor": "4.1/受控更新" }
      ],
      "owner_suggestion": "QA_DOC_CONTROL",
      "approval_gate": ["QA_REVIEW", "ENG_REVIEW"]
    },
    {
      "category": "Verification/Validation",
      "item": "Process Re-Validation",
      "rationale": "关键工艺参数改变触发再确认；需评估是否影响既有验证结论。",
      "confidence": "medium",
      "evidence": [{ "doc_id": "SOP-ProcessVal-010", "version": "v2.1", "status": "effective", "anchor": "5.3/再验证触发" }],
      "owner_suggestion": "ENG_VALIDATION",
      "approval_gate": ["QA_REVIEW"]
    }
  ],
  "needs_more_info": [
    { "field": "affected_products", "why": "缺少适用产品/项目范围，无法判断培训与注册影响范围。" }
  ]
}
```

## 5. 融合多家体系的设计（关键）

### 5.1 通用对象模型（Minimal Common Model）

V1 只定义最小通用字段，避免强行统一各公司的体系细节。

- `Tenant`：company_id，name。
- `User`：user_id，roles，org_units。
- `Document`：doc_id，title，doc_type，version，status(effective/obsolete/draft)，owner，tags(process/product/project)，source_uri。
- `Process`：process_id，name，process_type(design/production/qa/ra/supply/others)。
- `Control`：control_id，control_type(regulation/standard/internal)，ref(条款号/章节)，title。
- `RecordType`：record_type_id，name，template_doc_id。
- `Product`：product_id，name，family。
- `Project`：project_id，name。
- `Change`：change_id，change_type，severity，scope(tags)，description，attachments。
- `Relation`：from_type/from_id，to_type/to_id，relation_type(covers/depends_on/produces/required_by/verified_by/...)。

### 5.2 体系映射层（Mapping Layer）

每个租户用一份配置把其“文档类型、流程节点、字段名、审批点、责任角色”映射到通用模型与输出协议。

- 字段映射：客户变更单字段 -> V1 Change 字段。
- 术语映射：客户文档类型/过程分类 -> V1 doc_type/process_type。
- 角色映射：客户组织角色 -> V1 owner_suggestion/approval_gate。
- 规则模板：不同公司可以启用不同的“影响规则集”，只需改配置，不改核心代码。

示例配置见：`doc/product/schemas/tenant-mapping.v1.json` 与 `doc/product/examples/tenant-mapping.example.json`。

## 6. 规则与提示的最小化策略（避免变成“玄学问答”）

- 规则优先：能用结构化规则解决的，不让模型自由发挥。
- 证据优先：先检索命中文档，再让模型写“依据+解释+建议动作”。
- 输出受限：必须按固定 JSON/表格结构返回，便于审计与写回。
- 无证据不结论：允许输出“信息不足，需要补充X文档/字段”。

补充（建议作为对外“安全阀”写进产品约束）：

- 角色化提示词：QA/RA/工程不同角色看到的输出粒度不同（例如RA侧只给“更新清单与待确认问题”，不直接给合规结论）。
- 禁止自由扩写：模型只允许在受控字段内生成，不允许新增“未定义字段/流程动作”（避免越权派单、越权定结论）。
- 关键判断可解释：所有“触发原因”必须回链到规则或证据引用（可展示为“规则ID + 命中证据”）。

## 7. 与现有系统的集成方式（你们自研体系适用，也便于对外复制）

### 7.1 连接器接口（最小集）

- `ListDocuments(user, query, filters)`：按权限返回文档元数据与可检索ID。
- `GetDocument(doc_id, version)`：拉取正文或可引用片段。
- `UpsertDocumentMetadata(doc_id, metadata)`：更新版本、生效状态、标签等（可选）。
- `GetChange(change_id)`：读取变更单。
- `WriteImpactDraft(change_id, impact_json)`：写回影响分析草稿。
- `AuditLog(event)`：写入审计日志（必需）。

建议协议化（降低“每家客户一套字段”的实施成本）：

- 影响分析草稿 Schema：`doc/product/schemas/impact-analysis-draft.v1.json`（示例：`doc/product/examples/impact-analysis-draft.example.json`）
- 审计事件 Schema：`doc/product/schemas/audit-event.v1.json`
- QMS写回 payload Schema：`doc/product/schemas/qms-writeback-payload.v1.json`（示例：`doc/product/examples/qms-writeback-payload.example.json`）

建议把接口合同单独交付给客户IT（减少实施扯皮）：`doc/product/connector-contracts.v1.md`。

### 7.2 本地 RAG 的复用方式

- 保留现有检索与向量库。
- 增加“权限过滤前置”能力：先得到允许的 doc_id 列表，再做检索/重排。
- 增加“引用定位”能力：片段级ID、章节标题、页码或锚点，用于证据回链。

### 7.3 受控文档分散在个人电脑的部署/取证方式（内网本地大模型友好）

当“受控文档主要在各自电脑上”，V1 建议优先支持两种模式（不要求改动客户现有体系）：

- 模式A：本机取证（Edge Evidence）
  - 每台电脑运行轻量“证据连接器/索引器”（可选）：只在本机索引本机受控文档。
  - 中央服务只接收：最小元数据 + 片段引用信息（或仅 doc_id/anchor，不上传正文），具体由客户策略决定。
  - 适合：文档不允许集中存放、部门隔离强、需要“证据不出电脑”的客户。
- 模式B：证据包（Evidence Bundle）交换
  - 用户从本机导出“证据包”（可脱敏/仅元数据/原文），导入到内网审阅环境用于生成草稿与审计留存。
  - 适合：PoC/跨部门评审/跨电脑复现；对客户现有文控系统侵入最小。

关键点：无论哪种模式，系统都只把“引用锚点 + 版本状态 + 权限结果”当作证据链核心，避免变成“上传文件=合规”。

### 7.4 不与 ERP/QMS/PLM 冲突的原则（销售必答）

- 定位：本产品不是系统台账（System of Record），不替代 ERP/QMS/PLM/EDMS；它产出“草稿 + 证据 + 任务建议”。
- 落地方式：通过 `WriteImpactDraft` / 导出 JSON/CSV，把结果回写到客户现有流程节点；审批与签名仍以客户系统为准。
- 风险控制：默认不自动触发流程动作（派单/审批/发布），必须“人审签发”后才允许写回或进入下一节点。

## 8. 数据治理与审计（QA/RA 关心点）

- 受控入库：只有“已批准且有效”的文档进入可检索索引；作废文件可检索但默认不用于结论，除非明确需要历史追溯。
- 版本不可变：文档版本以 hash 固定；更新即新版本。
- 审计可追溯：记录用户、时间、输入、命中文档版本、引用片段ID、输出、确认人。
- 越权拦截：检索与引用均按权限过滤；发现越权引用直接拒绝输出。

补充（对外交付常见问题）：

- 导出分级：支持 `redacted/metadata/full` 三档导出策略，避免证据原文外发造成泄密风险。
- 审计包/交付包：
  - 审计包（Audit Pack）：包含输入、命中文档版本、引用锚点、输出草稿、签发信息、模型/提示/规则版本与校验hash。
  - 交付包（Delivery Pack）：用于跨部门/客户PoC交付的“单文件”，内含报告、矩阵/任务清单CSV、映射与校验hash，便于在另一台电脑复现与核验。

建议统一格式（便于客户安全/审计部门评审）：

- Audit Pack Schema：`doc/product/schemas/audit-pack.v1.json`，示例：`doc/product/examples/audit-pack.example.json`
- Delivery Pack Schema：`doc/product/schemas/delivery-pack.v1.json`，示例：`doc/product/examples/delivery-pack.example.json`

### 8.1 数据质量门禁（避免“资料脏导致AI不靠谱”）

- 必填元数据校验：缺少 `doc_id/version/status/doc_type/owner/anchor` 的文档禁止进入“可引用证据”集合。
- 版本冲突检测：同一 `doc_id` 多个“effective”版本时，强制标红并阻断结论输出。
- 锚点可用性：锚点失效或片段为空时，输出“证据无效/需补齐”而不是结论。
- 作废/历史版本策略：默认不用于结论；若允许使用，必须显式标注“历史追溯用途”并记录审批人。

### 8.2 责任与权限矩阵（RACI最小集）

- QA：影响分析草稿审核与签发；最终结论把关。
- RA：注册影响判断与对外沟通材料确认；不由AI直接下结论。
- 研发/工艺：变更技术细节与验证/确认建议评估。
- IT/安全：权限过滤、审计留存与导出策略控制。

## 9. V1 范围（建议用来和质量部门对齐）

- 只做 1 个流程：变更影响分析。
- 只覆盖 3 类影响：受控文件、验证/确认、培训。
- RA/注册影响先做“提示与清单”，结论必须 RA 人工确认。
- 输出以“草稿+证据引用”为主，不自动发起审批流动作。

## 10. 验收标准（建议 KPI）

- 影响清单漏项率：对历史样本集，关键影响项漏项率下降到可接受阈值（由 QA 定）。
- 引用正确率：引用到正确文件版本与定位的比例。
- 越权率：0。
- 处理效率：变更影响分析的平均耗时降低（例如从小时级到分钟级草稿）。

补充建议（便于采购/验收对齐）：

- 召回率/覆盖率：对黄金集的“关键影响项”召回率达到目标阈值。
- 误报率：非必要影响项的误报比例不超过阈值（由QA/RA定）。
- 审计完整率：每次输出都有完整审计链与可验证hash。

## 11. 需要质量部门拍板的问题（讨论清单）

- “受控文件”的判定规则与最小元数据集是否认可。
- 作废/历史版本是否允许作为证据引用，什么场景允许。
- 影响分析草稿的签发责任与审批点定义。
- 审计日志保留期限与访问权限。
- 是否需要对接电子签名与记录控制要求（如 21 CFR Part 11），V1 可先预留接口。

## 12. 商业化补充（从 V1 到可对外销售）

下面这些不是“功能锦上添花”，而是对外交付时客户必问、且决定能否规模化复制的能力。可以把它当作“销售版验收清单”：缺一两项也能做 POC，但缺太多就会变成项目制、难复制、难规模化。

### 12.1 产品合规定位包（避免被误解为临床 AI）

- Intended Use/非临床声明：仅用于 QMS/RA 过程控制与文档/证据辅助。
- 禁止输出：诊断/治疗建议、临床决策支持。
- 对外材料：产品说明书、边界声明、典型风险与控制措施清单（便于客户法务/合规审核）。

### 12.2 受控入库与数据治理（“上传到服务器”不等于可用）

- 入库最小元数据：doc_id、doc_type、版本、状态（draft/effective/obsolete）、适用范围（产品/过程/项目）、Owner、审批信息。
- 审批后入索引：仅有效版本进入可检索索引；草稿可存储但不可引用为结论证据。
- 版本不可变：以 hash 固定版本；更新即新版本并保留历史。
- 质量校验：缺元数据/版本冲突/作废未标注等情况可发现、可提示补齐、可追踪闭环。

### 12.3 权限/隔离与审计（企业采购的硬门槛）

- 多租户隔离：租户级数据与向量库隔离（至少逻辑隔离，优选物理隔离）。
- 权限前置过滤：先做 doc_id 权限过滤，再检索/重排/生成（避免“检索到但遮挡”）。
- 审计日志：记录用户、输入、命中文档版本、引用锚点、模型/提示版本、签发人、写回结果；日志留存策略可配置。
- 审计可信：日志不可篡改（WORM/签名链/外部审计库任选其一），支持一键导出“审计包”。

### 12.4 证据引用工程化（可点击、可校验、可回链）

- 引用锚点：章节路径/页码/段落ID/片段ID，能回链到源系统位置。
- 引用校验：权限、版本状态、生效性校验；无证据不结论，允许输出“信息不足”与补齐建议。
- 引用失效处理：当文档更新/作废导致锚点失效时，能自动告警并提示重新签发/复核。

### 12.5 配置化交付（适配多家体系而不改代码）

- 体系映射：字段映射、术语映射、角色/审批点映射。
- 规则模板：影响分析规则（触发条件/影响项/审批门禁/任务模板）配置化，可版本化与回滚。
- 连接器 SDK：文档库、变更系统、eQMS/PLM、培训系统的标准接口与适配器。
- 配置验证：提供“回放/沙盒”能力，导入历史单据即可验证映射与规则是否正确（减少实施风险）。

### 12.6 评测与回归（避免“越调越飘”）

- 客户黄金集：历史变更单回放集 + 标准答案（影响项与证据）。
- 指标门槛：漏项率、错引率、越权率=0、响应时延；上线前后持续回归。
- 版本管理：模型、提示词、规则模板、知识库索引均需版本化；任何变更必须可回滚、可追责。

### 12.7 私有化部署与运维（能交付、能升级、能保障）

- 部署形态：单机/集群可选；支持离线安装；一键升级与回滚。
- 运维能力：健康检查、指标监控、告警、容量规划、备份恢复、灾备演练清单。
- 性能与体验：响应时延目标、并发目标、索引更新时窗（例如夜间批量入库）可配置。

### 12.8 安全与隐私（安全部必问）

- 数据分级与脱敏：敏感字段（客户信息/供应商价格/批记录等）可配置脱敏策略。
- DLP 与外发控制：导出、下载、复制、截图水印等策略可选。
- 安全基线：最小权限、密钥管理、漏洞扫描与补丁策略、渗透测试报告（或第三方测评）准备。

### 12.9 交付与商业化“产品包”

- POC 包：2-4 周的接入清单、数据准备清单、验收口径与 KPI、演示脚本。
- 实施包：连接器开发规范、配置模板、上线 SOP、培训材料、变更管理（组织与流程）手册。
- 定价与模块：按模块（变更影响/投诉分流/CAPA助手/审计取证）、按租户/站点/用户/并发定价均可；先做“变更影响+审计包”作为标准入门款。

## 13. 最终产品形态（销售版的“简单易用”落点）

对外销售时，建议把形态收敛成“一个工作台 + 两个配置工坊 + 三类可交付输出”，避免看起来像“一个聊天框”：

- 工作台（给QA/RA/工程）：变更单 -> 影响草稿（矩阵/清单）-> 证据引用 -> 行动项 -> 人审签发 -> 写回/导出。
- 配置工坊A：租户映射（字段/术语/角色/审批点/证据类型）。
- 配置工坊B：规则模板与回放评测（导入历史变更单回放，查看漏项/错引/越权/时延指标）。
- 输出物（可交付）：审计包、交付包、对接payload（QMS写回/任务/培训清单等）。

## 14. PoC 落地路线图（2-4周，避免项目化失控）

### 14.1 第1周：对齐口径 + 数据准备

- 确认 V1 边界：只做“变更影响分析草稿”，不做临床/诊疗输出。
- 选 30-100 条历史变更单作为“黄金集回放样本”（脱敏），并给出QA认可的关键影响项清单（做评测基准）。
- 确认受控文档最小元数据：`doc_id/version/status/doc_type/owner/anchor`。

### 14.2 第2周：映射与连接器打通（不改客户体系）

- 完成租户映射：字段映射、术语映射、角色/审批点映射（参考 `doc/product/schemas/tenant-mapping.v1.json`）。
- 接入最小连接器：读变更单、按权限列文档、拉取可引用片段、写审计日志（写回先导出payload即可）。

### 14.3 第3周：规则模板固化 + 回放评测

- 把“影响规则集”版本化：每次变更有规则版本号，可回滚。
- 运行回放评测：对黄金集统计漏项率/错引率/越权率/时延；明确上线门槛（由QA拍板）。

### 14.4 第4周：签发门禁 + 审计/交付输出

- 启用“人审签发”门禁：未签发不得写回；导出审计包/交付包用于质量留存与跨电脑复现。
- 完成PoC演示脚本：一键回放2-3个典型变更，质量部能复述“证据链与门禁”逻辑。

## 15. 风险与控制（销售/合规说明书可直接复用）

- 风险：AI输出误判导致流程误导。
  - 控制：无证据不结论 + 人审签发门禁 + 规则优先 + 输出受限结构化。
- 风险：证据引用失效或版本错用。
  - 控制：锚点校验 + 版本冲突检测 + 作废/历史策略显式标注。
- 风险：越权访问或敏感信息外泄。
  - 控制：权限前置过滤 + 导出分级 + 角色导出门禁 + 审计留痕。

## 16. 对外交付材料清单（销售可复制）

- 产品定位说明（Intended Use + 非临床声明）。
- PoC交付清单与验收口径（参见 `doc/product/poc-delivery-checklist-change-impact.md`）。
- 对外一页纸（销售/客户宣讲）：`doc/product/sales-onepager-change-impact.md`
- 数据准备清单（变更单字段 + 受控文档最小元数据）。
- 集成接口说明（最小连接器接口定义）。
- 审计/交付包样例（含hash校验说明）。
- 产品级MVP交付清单（上线/验收/运维）（参见 `doc/product/product-mvp-delivery-pack.md`）。
- 验收测试计划（QA/RA/IT共用）：`doc/product/acceptance-test-plan-change-impact.md`
- 安全与隐私检查清单（客户安全部用）：`doc/product/security-privacy-checklist.md`
- 黄金集回放评测规范（回归与验收指标口径）：`doc/product/evaluation-playback-spec.md`
- MVP 架构与数据流（给IT/安全/质量评审）：`doc/product/mvp-architecture-change-impact.md`
- 角色与权限矩阵（门禁与职责对齐）：`doc/product/roles-permissions-matrix.md`

## 17. 附录A：租户映射示例说明（实现“多体系可配置”）

示例文件：`doc/product/examples/tenant-mapping.example.json`。
Schema 文件：`doc/product/schemas/tenant-mapping.v1.json`。

- `field_mapping`：把客户变更单字段映射为统一字段（含风险/范围/供应商/软件）。
- `term_mapping`：把客户术语映射为统一枚举（文档类型/流程类型/变更类型）。
- `role_mapping`：把客户组织角色映射到输出责任角色与审批门禁。
- `impact_templates`：影响规则模板（可版本化）；支持按 `change_type` / `severity` 触发不同的影响类别与审批门禁，并可声明 `impact_doc_types/impact_categories/owner_suggestion/approval_gates/evidence_requirements`。

其中 `evidence_requirements` 用于把“无证据不结论”从口号落到配置上（可被审计/回放/回归）：

- `min_evidence_types`：该规则下，至少需要哪些类型的证据才能输出结论，否则输出“信息不足/需补齐”。
- `min_effective_evidence_count`：至少需要多少条“effective”证据（避免全是draft/obsolete）。
- `require_anchor`：是否强制要求锚点可回链（无锚点则不允许结论）。
