export function createTemplateExtractor(deps = {}) {
  const { nowIso, newTemplateId, defaultTemplateSkeleton } = deps;

  const HEADING_KEYWORDS = [
    "目的",
    "范围",
    "职责",
    "术语",
    "定义",
    "缩略语",
    "流程",
    "记录",
    "附件",
    "参考",
    "产品",
    "风险",
    "验证",
    "确认",
    "管理评审",
    "资源",
    "采购",
    "生产",
    "检验",
    "校准",
    "CAPA",
    "不合格",
    "变更",
    "设计",
    "临床",
    "一致性",
    "文件控制",
    "质量方针",
    "质量目标",
    "法规",
    "标准",
    "适用",
    "标签",
    "说明书",
    "追溯",
    "培训"
  ];

  const REQUIRED_SECTION_KEYS = [
    "目的",
    "范围",
    "职责",
    "产品",
    "风险",
    "验证",
    "确认",
    "变更",
    "法规",
    "标准",
    "文件控制",
    "记录"
  ];

  const REQUIRED_FIELD_KEYS = [
    "产品名称",
    "品名",
    "型号",
    "规格",
    "版本",
    "变更",
    "预期用途",
    "适用范围",
    "生产商",
    "注册人",
    "风险等级",
    "管理类别"
  ];

  const FIELD_KEYWORDS = [
    { label: "产品名称", keys: ["产品名称", "品名"] },
    { label: "型号/规格", keys: ["型号", "规格"] },
    { label: "预期用途/适用范围", keys: ["预期用途", "适用范围", "适应症"] },
    { label: "适用人群/禁忌症", keys: ["适用人群", "禁忌", "禁忌症"] },
    { label: "风险控制", keys: ["风险", "危害", "风险控制"] },
    { label: "关键性能指标", keys: ["性能", "关键性能", "指标"] },
    { label: "验证/确认结论", keys: ["验证", "确认", "结论"] },
    { label: "软件版本/配置", keys: ["软件", "版本", "配置"] },
    { label: "UDI/追溯", keys: ["UDI", "追溯", "唯一标识"] },
    { label: "适用法规/标准", keys: ["法规", "标准", "ISO", "YY/T", "EN", "FDA"] },
    { label: "编制/审核/批准", keys: ["编制", "审核", "批准"] }
  ];

  const HEADER_CELL_KEYS = ["名称", "项目", "内容", "要求", "说明", "备注", "编号", "版本", "责任", "记录"];

  const safeNow = () => (typeof nowIso === "function" ? nowIso() : new Date().toISOString());
  const safeNewId = () => (typeof newTemplateId === "function" ? newTemplateId() : `TPL-${Date.now()}`);
  const safeDefaultTemplate = () =>
    typeof defaultTemplateSkeleton === "function"
      ? defaultTemplateSkeleton()
      : {
          template_id: safeNewId(),
          name: "新模板",
          version: "1.0",
          created_at: safeNow(),
          updated_at: safeNow(),
          status: "draft",
          owner: "",
          approvals: [],
          change_log: [],
          doc_type_id: null,
          source: { kind: "manual" },
          sections: [],
          fields: []
        };

  const normalizeLooseKey = (text) =>
    String(text || "")
      .toLowerCase()
      .trim()
      .replace(/\s+/g, "")
      .replace(/[，。、“”"':：;；\(\)（）\[\]【】《》<>·]/g, "");

  const containsAny = (text, needles) => {
    const t = normalizeLooseKey(text);
    for (const n of needles || []) {
      if (!n) continue;
      if (t.includes(normalizeLooseKey(n))) return true;
    }
    return false;
  };

  const isNoiseLine = (line) => {
    const t = String(line || "").trim();
    if (!t) return false;
    if (/^[-_]{3,}$/.test(t)) return true;
    if (/^(第\s*\d+\s*页)(\s*\/\s*共\s*\d+\s*页)?$/.test(t)) return true;
    if (/^\d+\s*\/\s*\d+$/.test(t)) return true;
    if (/^page\s*\d+(\s*of\s*\d+)?$/i.test(t)) return true;
    if (/^\d+\s*of\s*\d+$/i.test(t)) return true;
    if (/^\s*(confidential|机密|保密|版权所有|copyright)\b/i.test(t)) return true;
    return false;
  };

  const escapeRegExp = (text) => String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const stripHeadingPrefix = (title) => {
    let t = String(title || "").trim();
    t = t.replace(/^#{1,6}\s+/, "");
    t = t.replace(/^\d+(?:\.\d+)*[、\.)]?\s*/, "");
    t = t.replace(/^\(?\d+\)?[、\.)]?\s*/, "");
    t = t.replace(/^（?[一二三四五六七八九十]+）?[、\.)]?\s*/, "");
    t = t.replace(/^第\s*[一二三四五六七八九十0-9]+\s*(章|节|部分|篇)\s*/, "");
    t = t.replace(/^(chapter|section)\s*\d+(\.\d+)*\s*/i, "");
    t = t.replace(/^[IVX]+\.?\s*/i, "");
    t = t.replace(/^[A-Z]\.?\s+/, "");
    return t.trim();
  };

  const headingLevelFromPrefix = (prefix, fallback = 1) => {
    if (!prefix) return fallback;
    if (/^\d+(?:\.\d+)*$/.test(prefix)) return prefix.split(".").length;
    if (/^[IVX]+$/i.test(prefix)) return 1;
    if (/^[A-Z]$/i.test(prefix)) return 2;
    if (/^[一二三四五六七八九十]+$/.test(prefix)) return 1;
    return fallback;
  };

  const likelyHeadingHeuristic = (line, prev, next) => {
    const t = String(line || "").trim();
    if (!t) return false;
    if (t.length > 40) return false;
    if (/[。！？；;]$/.test(t)) return false;
    const prevBlank = !String(prev || "").trim();
    const nextBlank = !String(next || "").trim();
    if (containsAny(t, HEADING_KEYWORDS)) return true;
    if (/^[A-Z0-9\s\-_/]{4,40}$/.test(t)) return true;
    if (prevBlank && !nextBlank && t.length <= 24) return true;
    return false;
  };

  function detectHeading(line, prev, next) {
    const t = String(line || "").trim();
    if (!t) return null;
    if (t.length > 120) return null;
    let m = t.match(/^(#{1,6})\s+(.+)$/);
    if (m) return { title: stripHeadingPrefix(m[2]), level: m[1].length, raw: t, kind: "md" };

    m = t.match(/^([0-9]+(?:\.[0-9]+){0,5})[、\.)\s]+(.+)$/);
    if (m) return { title: stripHeadingPrefix(m[2]), level: headingLevelFromPrefix(m[1], 1), raw: t, kind: "num" };

    m = t.match(/^\(?([0-9]+)\)?[、\.)]\s*(.+)$/);
    if (m) return { title: stripHeadingPrefix(m[2]), level: 2, raw: t, kind: "num" };

    m = t.match(/^（?([一二三四五六七八九十]{1,3})）?[、\.)\s]+(.+)$/);
    if (m) return { title: stripHeadingPrefix(m[2]), level: headingLevelFromPrefix(m[1], 1), raw: t, kind: "cn" };

    m = t.match(/^([IVX]{1,6})\.?\s+(.+)$/i);
    if (m) return { title: stripHeadingPrefix(m[2]), level: headingLevelFromPrefix(m[1], 1), raw: t, kind: "roman" };

    m = t.match(/^([A-Z])\.?\s+(.+)$/);
    if (m) return { title: stripHeadingPrefix(m[2]), level: headingLevelFromPrefix(m[1], 2), raw: t, kind: "alpha" };

    m = t.match(/^第\s*([一二三四五六七八九十0-9]+)\s*(章|节|部分|篇)\s*(.+)?$/);
    if (m) return { title: stripHeadingPrefix(m[3] || t), level: 1, raw: t, kind: "cn_chapter" };

    m = t.match(/^(chapter|section)\s*([0-9]+(?:\.[0-9]+)*)\s*(.+)$/i);
    if (m) return { title: stripHeadingPrefix(m[3]), level: headingLevelFromPrefix(m[2], 1), raw: t, kind: "en_chapter" };

    if (likelyHeadingHeuristic(t, prev, next)) {
      return { title: stripHeadingPrefix(t), level: 1, raw: t, kind: "heur" };
    }
    return null;
  }

  const normalizeLabel = (label) => {
    let t = String(label || "").trim();
    t = t.replace(/^[-*•\d\)\(\[\]（）、\.]\s*/, "");
    t = t.replace(/[：:]+$/, "");
    t = t.replace(/[\[\(（](必填|选填|可选|必需|推荐)[\]\)）]/g, "");
    return t.trim();
  };

  const isPlaceholderValue = (val) => {
    const t = String(val || "").trim();
    if (!t) return true;
    if (/^[_＿\-—\s]{2,}$/.test(t)) return true;
    if (/^(待补充|待填写|填写|N\/A|NA|无|未提供)$/i.test(t)) return true;
    return false;
  };

  const maxLenForLabel = (label) => {
    const t = String(label || "");
    if (containsAny(t, ["用途", "范围", "描述", "概述", "说明", "目的", "要求"])) return 400;
    return 160;
  };

  const isValidFieldLabel = (label) => {
    const t = normalizeLabel(label);
    if (!t) return false;
    if (t.length < 2 || t.length > 36) return false;
    if (/^\d+$/.test(t)) return false;
    if (!/[\u4e00-\u9fa5A-Za-z]/.test(t)) return false;
    return true;
  };

  const isHeaderRow = (cells) => {
    if (!Array.isArray(cells) || cells.length < 2) return false;
    return cells.every((c) => containsAny(c, HEADER_CELL_KEYS));
  };

  const splitTableCells = (line) => {
    const t = String(line || "").trim();
    if (!t) return [];
    if (t.includes("|")) {
      const raw = t.split("|").map((x) => x.trim());
      const cells = raw.filter((x, idx) => !(idx === 0 && x === "") && !(idx === raw.length - 1 && x === ""));
      return cells.filter((x) => x.length > 0);
    }
    if (/\t/.test(t)) {
      return t.split(/\t+/).map((x) => x.trim()).filter(Boolean);
    }
    if (/\s{2,}/.test(t)) {
      return t.split(/\s{2,}/).map((x) => x.trim()).filter(Boolean);
    }
    return [];
  };

  function analyzeText(text) {
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    const sections = [];
    const headings = [];
    let current = { title: "未命名", level: 0, content: [] };
    const headingKeys = new Set();

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const prev = i > 0 ? lines[i - 1] : "";
      const next = i + 1 < lines.length ? lines[i + 1] : "";
      if (isNoiseLine(raw)) continue;
      const candidate = detectHeading(raw, prev, next);
      if (candidate && candidate.title) {
        if (current.title || current.content.length > 0) {
          sections.push({ ...current, content: current.content.join("\n").trim() });
        }
        const title = candidate.title;
        const key = normalizeLooseKey(title);
        if (key && !headingKeys.has(key)) {
          headingKeys.add(key);
          headings.push({ title, level: candidate.level, raw: candidate.raw, kind: candidate.kind });
        }
        current = { title, level: candidate.level, content: [] };
        continue;
      }
      current.content.push(raw);
    }

    if (current.title || current.content.length > 0) {
      sections.push({ ...current, content: current.content.join("\n").trim() });
    }

    const filteredSections = sections.filter((s) => s.title && String(s.content || "").trim().length > 0);
    return { lines, headings, sections: filteredSections };
  }

  function extractHeadingsFromText(text) {
    const analysis = analyzeText(text);
    return analysis.headings.map((h) => h.title);
  }

  function splitTextByHeadings(text) {
    const analysis = analyzeText(text);
    return analysis.sections.map((s) => ({ title: s.title, content: s.content || "" })).filter((s) => s.content && s.content.length > 0);
  }

  function extractFieldValueFromText(text, label) {
    const lines = String(text || "").split(/\r?\n/);
    const key = String(label || "").trim();
    if (!key) return "";
    const variants = Array.from(
      new Set(
        [key]
          .concat(key.split(/[\/、，,]/).map((x) => x.trim()))
          .map((x) => x.trim())
          .filter((x) => x.length >= 2)
      )
    );

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = String(line || "").trim();
      if (!t) continue;
      if (isNoiseLine(t)) continue;
      const kv = t.match(/^([^:：=]{1,36})\s*[:：=]\s*(.+)$/);
      if (kv) {
        const k = normalizeLabel(kv[1]);
        if (variants.some((v) => normalizeLooseKey(k) === normalizeLooseKey(v))) {
          const val = kv[2].trim();
          if (!isPlaceholderValue(val)) return val;
        }
      }
      const dash = t.match(/^([^:：=]{1,36})\s*[-—]\s*(.+)$/);
      if (dash) {
        const k = normalizeLabel(dash[1]);
        if (variants.some((v) => normalizeLooseKey(k) === normalizeLooseKey(v))) {
          const val = dash[2].trim();
          if (!isPlaceholderValue(val)) return val;
        }
      }
      const cells = splitTableCells(t);
      if (cells.length >= 2) {
        const k = normalizeLabel(cells[0]);
        if (variants.some((v) => normalizeLooseKey(k) === normalizeLooseKey(v))) {
          const val = String(cells[1] || "").trim();
          if (!isPlaceholderValue(val)) return val;
        }
      }
      const keyOnly = t.replace(/[：:]+$/, "").trim();
      if (variants.some((v) => normalizeLooseKey(keyOnly) === normalizeLooseKey(v))) {
        const next = lines.slice(i + 1).find((x) => String(x || "").trim().length > 0);
        if (next) {
          const nextText = String(next || "").trim();
          if (!isNoiseLine(nextText) && nextText.length <= maxLenForLabel(label)) {
            if (!detectHeading(nextText, t, lines[i + 2] || "")) return nextText;
          }
        }
      }
      for (const v of variants) {
        const rx = new RegExp(`${escapeRegExp(v)}\\s*(?:为|是|:|：|=)?\\s*([^，。;；\\n]{1,${maxLenForLabel(label)}})`);
        const m = t.match(rx);
        if (m) {
          const val = m[1].trim();
          if (!isPlaceholderValue(val)) return val;
        }
      }
    }
    return "";
  }

  function extractFieldsFromText(text, headings = []) {
    const lines = String(text || "").split(/\r?\n/);
    const headingKeys = new Set((headings || []).map((h) => normalizeLooseKey(h)));
    const fields = [];
    const fieldMap = new Map();

    const upsertField = (label, example, source) => {
      if (!isValidFieldLabel(label)) return;
      const clean = normalizeLabel(label);
      const key = normalizeLooseKey(clean);
      if (headingKeys.has(key)) return;
      const required = containsAny(clean, REQUIRED_FIELD_KEYS);
      const existing = fieldMap.get(key);
      if (existing) {
        if (!existing.example && example && !isPlaceholderValue(example)) existing.example = example;
        existing.sources = Array.from(new Set([...(existing.sources || []), source].filter(Boolean)));
        if (required) existing.required = true;
        return;
      }
      const field = {
        field_id: "",
        label: clean,
        required,
        hint: "",
        example: !isPlaceholderValue(example) ? example || "" : "",
        sources: source ? [source] : []
      };
      fieldMap.set(key, field);
      fields.push(field);
    };

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const t = String(raw || "").trim();
      if (!t) continue;
      if (isNoiseLine(t)) continue;

      const kv = t.match(/^([^:：=]{1,36})\s*[:：=]\s*(.+)$/);
      if (kv) {
        const label = normalizeLabel(kv[1]);
        const val = String(kv[2] || "").trim();
        if (val.length <= maxLenForLabel(label)) upsertField(label, val, "kv");
        continue;
      }

      const dash = t.match(/^([^:：=]{1,36})\s*[-—]\s*(.+)$/);
      if (dash) {
        const label = normalizeLabel(dash[1]);
        const val = String(dash[2] || "").trim();
        if (val.length <= maxLenForLabel(label)) upsertField(label, val, "dash");
        continue;
      }

      const kvEmpty = t.match(/^([^:：=]{1,36})\s*[:：=]\s*$/);
      if (kvEmpty) {
        const label = normalizeLabel(kvEmpty[1]);
        const next = lines.slice(i + 1).find((x) => String(x || "").trim().length > 0) || "";
        const val = String(next || "").trim();
        if (val && val.length <= maxLenForLabel(label) && !detectHeading(val, t, "")) {
          upsertField(label, val, "kv_next");
        } else {
          upsertField(label, "", "kv_empty");
        }
        continue;
      }

      const cells = splitTableCells(t);
      if (cells.length >= 2) {
        if (isHeaderRow(cells)) continue;
        const label = normalizeLabel(cells[0]);
        const example = String(cells[1] || "").trim();
        upsertField(label, example, "table");
        continue;
      }

      const bullet = t.match(/^[-*•·]\s*(.+)$/);
      if (bullet) {
        const label = normalizeLabel(bullet[1]);
        if (isValidFieldLabel(label) && (containsAny(label, REQUIRED_FIELD_KEYS) || containsAny(label, FIELD_KEYWORDS.map((x) => x.label)))) {
          upsertField(label, "", "bullet");
          continue;
        }
      }

      const numbered = t.match(/^\(?\d+\)?[\.、\)]\s*(.+)$/);
      if (numbered) {
        const label = normalizeLabel(numbered[1]);
        if (isValidFieldLabel(label) && (containsAny(label, REQUIRED_FIELD_KEYS) || containsAny(label, FIELD_KEYWORDS.map((x) => x.label)))) {
          upsertField(label, "", "list");
          continue;
        }
      }

      const placeholder = t.match(/^(.{2,36})\s*[_＿]{2,}$/);
      if (placeholder) {
        const label = normalizeLabel(placeholder[1]);
        upsertField(label, "", "placeholder");
      }
    }

    const fullText = String(text || "");
    for (const c of FIELD_KEYWORDS) {
      if (containsAny(fullText, c.keys)) upsertField(c.label, "", "keyword");
    }

    let idx = 1;
    for (const f of fields) {
      f.field_id = `F-AUTO-${idx++}`;
    }
    return fields;
  }

  function buildTemplateFromText(text, source = {}) {
    const ts = safeNow();
    const analysis = analyzeText(text);
    const headings = analysis.headings || [];
    const useHeadings = headings.length >= 2;
    const sectionsRaw = useHeadings
      ? headings.slice(0, 24).map((h, idx) => ({
          section_id: `S-${idx + 1}`,
          title: h.title,
          required: idx < 8 || containsAny(h.title, REQUIRED_SECTION_KEYS),
          notes: "",
          level: h.level || 1
        }))
      : safeDefaultTemplate().sections;

    const extractedFields = extractFieldsFromText(text, headings.map((h) => h.title));
    const base = safeDefaultTemplate();
    const mergedFields = Array.from(
      new Map(
        [...(base.fields || []), ...(extractedFields || [])].map((f) => [normalizeLooseKey(f.label), f])
      ).values()
    );

    const headingDup = [];
    const fieldDup = [];
    const headingCounter = {};
    const headingTitles = {};
    for (const h of headings) {
      const k = normalizeLooseKey(h.title);
      headingCounter[k] = (headingCounter[k] || 0) + 1;
      headingTitles[k] = headingTitles[k] || [];
      headingTitles[k].push(h.title);
    }
    for (const [k, c] of Object.entries(headingCounter)) {
      if (c > 1) {
        headingDup.push({ key: k, titles: Array.from(new Set(headingTitles[k] || [])) });
      }
    }

    const fieldCounter = {};
    const fieldTitles = {};
    for (const f of mergedFields) {
      const k = normalizeLooseKey(f.label);
      fieldCounter[k] = (fieldCounter[k] || 0) + 1;
      fieldTitles[k] = fieldTitles[k] || [];
      fieldTitles[k].push(f.label);
    }
    for (const [k, c] of Object.entries(fieldCounter)) {
      if (c > 1) {
        fieldDup.push({ key: k, titles: Array.from(new Set(fieldTitles[k] || [])) });
      }
    }

    const extraction = {
      stats: {
        lines: analysis.lines.length,
        headings: headings.length,
        sections: sectionsRaw.length,
        fields: mergedFields.length
      },
      warnings: [
        !useHeadings ? "未识别出足够章节标题，已回退到默认模板骨架。" : null,
        mergedFields.length < 3 ? "提取到的字段较少，建议人工补充。" : null
      ].filter(Boolean),
      conflicts: {
        duplicate_headings: headingDup,
        duplicate_fields: fieldDup
      },
      samples: {
        headings: headings.slice(0, 8).map((h) => h.title),
        fields: mergedFields.slice(0, 8).map((f) => f.label)
      }
    };

    return {
      template_id: safeNewId(),
      name: source?.name || "从文档提取的模板",
      version: "1.0",
      created_at: ts,
      updated_at: ts,
      status: "draft",
      owner: "",
      approvals: [],
      change_log: [],
      doc_type_id: source?.doc_type_id || null,
      source: source || { kind: "extracted" },
      sections: sectionsRaw,
      fields: mergedFields,
      extraction
    };
  }

  return {
    extractHeadingsFromText,
    extractFieldsFromText,
    splitTextByHeadings,
    extractFieldValueFromText,
    buildTemplateFromText
  };
}
