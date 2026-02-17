# Docx 模板示例包

本目录提供 4 份 DocGen 示例模板（docx），用于演示“模板上传 → 渲染输出”的交付能力。

## 模板文件

- `quality_manual_template.docx` 质量手册
- `sop_doc_control_template.docx` SOP（文件控制）
- `risk_management_plan_template.docx` 风险管理计划
- `design_dev_plan_template.docx` 设计开发计划

## 使用方式

1. 启动服务器：`cd demo_iso/server` → `npm start`
2. 进入 DocGen 步骤 4，点击“上传 docx 模板”
3. 选择本目录的模板后生成 docx

## 变量与循环示例

单值变量：

- `{{doc_title}}`、`{{version}}`、`{{generated_at}}`、`{{doc_type_name}}`

循环变量：

- `{{#sections}}{{title}} - {{content}}{{/sections}}`
- `{{#fields}}{{label}}：{{value}}{{/fields}}`
- `{{#product_entries}}{{key}}：{{value}}{{/product_entries}}`

注意事项：

- 模板变量必须保持为连续文本（不要在 `{{...}}` 中间改样式/分段），否则会出现 `template_invalid`。
