# KB Test Seed Readme

## Files
- kb_test_seed_documents.json: pre-set KB extraction samples (190 rows)
- kb_test_query_cases.json: 20 query cases
- kb_test_score_cases.json: 10 score cases
- kb_test_feedback_cases.json: 20 feedback writeback cases
- kb_test_acceptance_dataset.json: acceptance-run compatible dataset

## Data Shape
Each document row includes:
- source_id
- source_type
- source_format
- title
- summary
- content
- url_or_ref
- published_at
- language
- confidence
- topic
- quality_tag

## Suggested Execution
1. Use run_kb_seed_ingest.py for batched ingest and ingest quality report.
2. Run acceptance/regression/matrix/gonogo scripts and archive reports.
