# 13 数据库与索引DDL草案

## 1. 文档信息
- 文档版本: v1.0
- 创建日期: 2026-02-16
- 来源: `doc/spec/05_数据与评分模型规格.md`、`doc/spec/06_接口与集成规格.md`
- 目标: 提供MVP阶段可直接落库的关系模型与索引基线。

## 2. 表设计总览
| 表名 | 作用 |
|---|---|
| `source_documents` | 外部/内部原始文档元数据 |
| `document_chunks` | 文档切片及向量索引引用 |
| `proposals` | 立项建议书主表 |
| `route_candidates` | 候选路线与约束 |
| `score_results` | 评分结果与门槛命中 |
| `evidence_links` | 结论与证据关联 |
| `feedback_records` | 评审与项目结果回写 |
| `ingest_jobs` | 入库任务日志 |

## 3. DDL草案（PostgreSQL）
```sql
CREATE TABLE source_documents (
  id BIGSERIAL PRIMARY KEY,
  source_id VARCHAR(128) NOT NULL UNIQUE,
  source_type VARCHAR(32) NOT NULL,
  title VARCHAR(300) NOT NULL,
  published_at TIMESTAMP NULL,
  captured_at TIMESTAMP NOT NULL,
  summary TEXT NULL,
  language VARCHAR(16) NULL,
  confidence NUMERIC(4,3) NOT NULL,
  url_or_ref TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE document_chunks (
  id BIGSERIAL PRIMARY KEY,
  source_document_id BIGINT NOT NULL REFERENCES source_documents(id),
  chunk_index INT NOT NULL,
  chunk_text TEXT NOT NULL,
  embedding_id VARCHAR(128) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(source_document_id, chunk_index)
);

CREATE TABLE proposals (
  id BIGSERIAL PRIMARY KEY,
  proposal_id VARCHAR(64) NOT NULL UNIQUE,
  objective TEXT NOT NULL,
  constraints JSONB NOT NULL,
  decision VARCHAR(32) NOT NULL,
  total_score NUMERIC(6,2) NULL,
  adjusted_total NUMERIC(6,2) NULL,
  model_version VARCHAR(32) NULL,
  proposal_md TEXT NULL,
  proposal_pdf_ref TEXT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE route_candidates (
  id BIGSERIAL PRIMARY KEY,
  proposal_id BIGINT NOT NULL REFERENCES proposals(id),
  route_code VARCHAR(16) NOT NULL,
  route_name VARCHAR(128) NOT NULL,
  route_desc TEXT NULL,
  key_experiments JSONB NOT NULL,
  risks JSONB NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(proposal_id, route_code)
);

CREATE TABLE score_results (
  id BIGSERIAL PRIMARY KEY,
  proposal_id BIGINT NOT NULL REFERENCES proposals(id),
  route_code VARCHAR(16) NOT NULL,
  technical_feasibility NUMERIC(5,2) NOT NULL,
  manufacturability NUMERIC(5,2) NOT NULL,
  cost_feasibility NUMERIC(5,2) NOT NULL,
  differentiation NUMERIC(5,2) NOT NULL,
  strategic_fit NUMERIC(5,2) NOT NULL,
  total_score NUMERIC(6,2) NOT NULL,
  adjusted_total NUMERIC(6,2) NULL,
  missing_ratio NUMERIC(4,3) NULL,
  gate_hits JSONB NOT NULL,
  explain_json JSONB NOT NULL,
  model_version VARCHAR(32) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE evidence_links (
  id BIGSERIAL PRIMARY KEY,
  proposal_id BIGINT NOT NULL REFERENCES proposals(id),
  claim_id VARCHAR(64) NOT NULL,
  source_document_id BIGINT NOT NULL REFERENCES source_documents(id),
  snippet TEXT NOT NULL,
  relevance_score NUMERIC(4,3) NOT NULL,
  confidence NUMERIC(4,3) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE feedback_records (
  id BIGSERIAL PRIMARY KEY,
  proposal_id BIGINT NOT NULL REFERENCES proposals(id),
  review_id VARCHAR(64) NOT NULL,
  adopted BOOLEAN NOT NULL,
  reason TEXT NOT NULL,
  stage_result VARCHAR(64) NULL,
  metric_snapshot JSONB NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE ingest_jobs (
  id BIGSERIAL PRIMARY KEY,
  job_id VARCHAR(64) NOT NULL UNIQUE,
  source_type VARCHAR(32) NOT NULL,
  status VARCHAR(32) NOT NULL,
  total_count INT NOT NULL DEFAULT 0,
  success_count INT NOT NULL DEFAULT 0,
  failed_count INT NOT NULL DEFAULT 0,
  error_message TEXT NULL,
  started_at TIMESTAMP NOT NULL,
  finished_at TIMESTAMP NULL
);
```

## 4. 索引建议
```sql
CREATE INDEX idx_source_documents_type_published ON source_documents(source_type, published_at DESC);
CREATE INDEX idx_source_documents_captured ON source_documents(captured_at DESC);
CREATE INDEX idx_document_chunks_source ON document_chunks(source_document_id);
CREATE INDEX idx_proposals_created_at ON proposals(created_at DESC);
CREATE INDEX idx_score_results_proposal_route ON score_results(proposal_id, route_code);
CREATE INDEX idx_feedback_records_review_id ON feedback_records(review_id);
CREATE INDEX idx_ingest_jobs_status_started ON ingest_jobs(status, started_at DESC);
```

## 5. 数据保留策略（MVP）
1. 原始文档与切片: 长期保留。
2. 任务日志: 保留12个月。
3. 临时中间产物: 保留90天。

## 6. 迁移策略
1. 使用版本化迁移工具（如 Alembic/Flyway）。
2. 每次迁移需包含回滚脚本。
3. 生产迁移前先在预生产回放并记录耗时。

## 7. 验收标准
1. DDL可在测试环境一次性执行成功。
2. 核心查询在基线数据规模下满足NFR时延目标。
3. 迁移脚本具备可回滚能力。
