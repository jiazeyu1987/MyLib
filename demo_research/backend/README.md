# Backend (Flask)

## Run
```bash
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python run.py
```

## Test
```bash
cd backend
pytest -q
```

## Migration (Alembic)
```bash
cd backend
python scripts/migrate.py upgrade --revision head
python scripts/migrate.py current
# rollback example
python scripts/migrate.py downgrade --revision base
```

## Acceptance Report (Run Pipeline)
```bash
cd backend
python scripts/run_acceptance.py --days 30
# optional custom dataset
python scripts/run_acceptance.py --dataset ../doc/spec/assets/acceptance_dataset.json
# strict gate mode (non-zero exit when overall_status != pass)
python scripts/run_acceptance.py --strict --triggered-by ci --environment ci --app-version mvp-0.1.0
# export output JSON for CI artifacts
python scripts/run_acceptance.py --output data/reports/latest_acceptance_run.json
```

## Weekly Trend Snapshot Job
```bash
cd backend
python scripts/run_weekly_trend.py --topics thermal,battery --time-window 12m
# strict mode with output artifact
python scripts/run_weekly_trend.py --strict --output data/trend_snapshots/latest_weekly_trend.json
```

## NFR Benchmark + Regression Report
```bash
cd backend
python scripts/run_nfr_benchmark.py --concurrency 20 --strict --output data/reports/latest_nfr_benchmark.json
python scripts/run_regression_round.py --strict --output data/reports/latest_regression_round.json
```

## One-Click Fullstack Test (Backend + Frontend)
```bash
python scripts/run_fullstack_test_suite.py --strict --frontend-install never
```

## Daily Execution Digest (JSON + Markdown)
```bash
python scripts/generate_daily_execution_digest.py --date 2026-02-18
# strict with optional required checks
python scripts/generate_daily_execution_digest.py --date 2026-02-18 --require-acceptance --require-nfr --require-coverage --strict
```

## Failure Drill (Intentional Failure Injection)
```bash
python scripts/run_test_failure_drill.py --strict --frontend-install never
```

## Workflow Failure Escalation Check
```bash
set DEFECT_TRIAGE_DEFAULT_ASSIGNEES=qa_owner,sre_owner
set DEFECT_TRIAGE_ASSIGNEES_CI_QUALITY_GATE=qa_owner
python scripts/check_workflow_failure_streak.py \
  --repo owner/repo \
  --workflow-name ci-quality-gate \
  --threshold 2 \
  --report-ref "https://github.com/owner/repo/actions/runs/123#artifacts" \
  --auto-ticket \
  --sample-runs-file ../doc/spec_test/assets/workflow_runs_sample.json
```

Issue triage policy:
- `backend/app/configs/defect_triage_policy.json`

Weekly frontend regression workflow:
- `.github/workflows/frontend-weekly-regression.yml`

## API Base
- `http://localhost:5000/api/v1`

Implemented MVP endpoints:
- `POST /ingest/jobs`
- `POST /ingest/files`
- `POST /query`
- `POST /evidence`
- `POST /routes/generate`
- `POST /score`
- `GET /score/config`
- `POST /score/evaluate`
- `POST /proposals`
- `POST /proposals/edit`
- `POST /proposals/confirm`
- `POST /trend`
- `POST /trend/weekly/run`
- `GET /trend/weekly/snapshots`
- `POST /feedback`
- `POST /feedback/weights/proposal`
- `POST /feedback/weights/approve`
- `POST /feedback/weights/rollback`
- `GET /feedback/weights/history`
- `GET /metrics/summary`
- `GET /metrics/acceptance`
- `POST /metrics/acceptance/run`
- `GET /metrics/acceptance/history`
- `GET /metrics/nfr/performance`
- `GET /metrics/nfr/stability`
- `GET /metrics/cost/summary`
- `GET /metrics/cost/alerts`
- `GET /metrics/observability/summary`
- `GET /metrics/observability/alerts`
- `GET /health`
