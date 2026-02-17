# 角色与权限矩阵（建议版）

目的：对外落地时，客户最关心“谁能做什么、哪些动作必须门禁”。本矩阵给出 MVP 建议，可按租户映射/客户组织调整。

## 1. 角色建议（最小集）

- `qa_manager`：质量负责人
- `qa_engineer`：质量工程师
- `ra_manager`：法规负责人
- `ra_specialist`：注册/法规专员
- `process_engineer`：工艺工程师
- `r_and_d_owner`：研发负责人
- `procurement_owner`：采购/供应链负责人
- `training_owner`：培训负责人
- `it_admin`：IT 管理员（系统配置与连接器）
- `auditor`：审计/只读角色

## 2. 权限矩阵（MVP建议）

动作 / 角色：

- 查看变更单与草稿：所有角色（按业务权限/系统权限）
- 生成影响分析草稿：`qa_engineer`、`process_engineer`、`ra_specialist`（可按客户收敛到 QA）
- 编辑草稿（补充说明/行动项备注）：`qa_engineer`、`ra_specialist`
- 证据引用确认/替换（选择证据锚点）：`qa_engineer`、`ra_specialist`
- 签发（人审门禁）：`qa_manager`（可选 `ra_manager` 联签）
- 导出 `redacted/metadata`：`qa_engineer`、`ra_specialist`、`qa_manager`、`ra_manager`
- 导出 `full`：仅 `qa_manager`、`ra_manager`（必须二次确认 + 审计留痕）
- 导出 Audit Pack / Delivery Pack：必须签发后；执行人同导出权限
- 导出 QMS writeback payload（draft）：`qa_engineer`、`qa_manager`
- 写回客户系统（草稿字段）：必须签发后，且仅 `qa_manager`（或客户指定）
- 修改租户映射/规则模板：`it_admin`（变更必须进入审计 + 版本化）
- 批准规则模板发布（若需要）：`qa_manager`、`ra_manager`
- 查看审计日志：`auditor`、`qa_manager`、`ra_manager`、`it_admin`（按租户隔离）

## 3. 强制门禁（不可关闭的底线）

- 越权引用拦截：任何角色都不得引用无权限文档。
- 无证据不结论：证据不足必须输出“信息不足/需补齐”，不得给强结论。
- 签发门禁：未签发不得写回主系统，不得导出对外交付件（Delivery Pack）。

