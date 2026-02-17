const fs = require("fs");
const path = require("path");
const { Document, Packer, Paragraph, HeadingLevel } = require("docx");

const outDir = path.resolve(__dirname, "..", "..", "assets", "docx-templates");

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function title(text) {
  return new Paragraph({ text, heading: HeadingLevel.TITLE });
}

function h1(text) {
  return new Paragraph({ text, heading: HeadingLevel.HEADING_1 });
}

function h2(text) {
  return new Paragraph({ text, heading: HeadingLevel.HEADING_2 });
}

function p(text) {
  return new Paragraph({ text });
}

function buildCommonBlocks() {
  return [
    p("{{doc_title}}"),
    p("版本：{{version}}"),
    p("生成时间：{{generated_at}}"),
    p("文档类型：{{doc_type_name}}"),
    p("")
  ];
}

function buildProductBlocks() {
  return [h1("产品信息"), p("{{#product_entries}}"), p("- {{key}}：{{value}}"), p("{{/product_entries}}"), p("")];
}

function buildFieldBlocks() {
  return [h1("字段字典"), p("{{#fields}}"), p("{{label}}：{{value}}"), p("{{/fields}}"), p("")];
}

function buildSectionBlocks() {
  return [h1("正文"), p("{{#sections}}"), h2("{{index}}. {{title}}"), p("{{content}}"), p("{{/sections}}")];
}

async function writeDocx(name, paragraphs) {
  const doc = new Document({ sections: [{ properties: {}, children: paragraphs }] });
  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(path.resolve(outDir, name), buffer);
}

async function buildTemplates() {
  ensureDir(outDir);

  await writeDocx(
    "quality_manual_template.docx",
    [
      title("质量手册模板"),
      ...buildCommonBlocks(),
      p("公司名称：{{field_map.公司名称}}"),
      p("质量方针：{{field_map.质量方针}}"),
      p("质量目标：{{field_map.质量目标}}"),
      p("适用法规/标准：{{field_map.适用法规_标准}}"),
      p(""),
      ...buildProductBlocks(),
      ...buildSectionBlocks()
    ]
  );

  await writeDocx(
    "sop_doc_control_template.docx",
    [
      title("SOP（文件控制）模板"),
      ...buildCommonBlocks(),
      p("文件编号：{{field_map.文件编号}}"),
      p("版本：{{field_map.版本}}"),
      p("生效日期：{{field_map.生效日期}}"),
      p("编制/审核/批准：{{field_map.编制_审核_批准}}"),
      p(""),
      ...buildProductBlocks(),
      ...buildSectionBlocks()
    ]
  );

  await writeDocx(
    "risk_management_plan_template.docx",
    [
      title("风险管理计划模板"),
      ...buildCommonBlocks(),
      p("产品名称：{{field_map.产品名称}}"),
      p("型号/规格：{{field_map.型号_规格}}"),
      p("风险等级：{{field_map.风险等级}}"),
      p("适用标准：{{field_map.适用标准_ISO_14971_等}}"),
      p("计划版本：{{field_map.计划版本}}"),
      p(""),
      ...buildProductBlocks(),
      ...buildSectionBlocks()
    ]
  );

  await writeDocx(
    "design_dev_plan_template.docx",
    [
      title("设计开发计划模板"),
      ...buildCommonBlocks(),
      p("项目名称：{{field_map.项目名称}}"),
      p("产品型号：{{field_map.产品型号}}"),
      p("计划周期：{{field_map.计划周期}}"),
      p("版本：{{field_map.版本}}"),
      p("负责人：{{field_map.负责人}}"),
      p(""),
      ...buildProductBlocks(),
      ...buildSectionBlocks()
    ]
  );
}

buildTemplates()
  .then(() => {
    // eslint-disable-next-line no-console
    console.log(`[docgen] templates written to ${outDir}`);
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error("[docgen] template generation failed:", err);
    process.exit(1);
  });
