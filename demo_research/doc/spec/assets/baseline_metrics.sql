-- baseline_metrics.sql
-- Purpose: Freeze MVP baseline metrics (K1~K7) in the current schema.
-- Dialect: PostgreSQL (compatible with SQLite adaptation if needed).
-- Replace :window_start / :window_end with actual timestamps before running.

-- Example:
-- \set window_start '2026-01-01 00:00:00'
-- \set window_end   '2026-02-29 00:00:00'

-- K2 (proxy): proposal preparation cycle in workdays (created_at -> updated_at)
SELECT
  'K2' AS kpi_id,
  ROUND(AVG(EXTRACT(EPOCH FROM (updated_at - created_at)) / 86400.0)::numeric, 4) AS value,
  COUNT(*)::int AS sample_size
FROM proposals
WHERE created_at >= :'window_start'::timestamp
  AND created_at < :'window_end'::timestamp;

-- K5 (proxy): evidence coverage rate from retrieval evaluation records
SELECT
  'K5' AS kpi_id,
  ROUND(AVG(citation_coverage)::numeric, 4) AS value,
  COUNT(*)::int AS sample_size
FROM retrieval_eval_records
WHERE created_at >= :'window_start'::timestamp
  AND created_at < :'window_end'::timestamp;

-- K7: suggestion adoption rate from feedback records
SELECT
  'K7' AS kpi_id,
  ROUND(AVG(CASE WHEN adopted THEN 1.0 ELSE 0.0 END)::numeric, 4) AS value,
  COUNT(*)::int AS sample_size
FROM feedback_records
WHERE created_at >= :'window_start'::timestamp
  AND created_at < :'window_end'::timestamp;

-- Manual KPIs (K1/K3/K4/K6 etc.) can be imported via KPI measurement table.
SELECT
  kpi_id,
  ROUND(AVG(value)::numeric, 4) AS value,
  SUM(sample_size)::int AS sample_size,
  MAX(created_at) AS latest_record_at
FROM kpi_measurements
WHERE created_at >= :'window_start'::timestamp
  AND created_at < :'window_end'::timestamp
GROUP BY kpi_id
ORDER BY kpi_id;
