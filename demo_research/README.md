# R&D Assistant MVP

Implemented from `doc/spec`:
- Flask backend APIs
- React frontend validation console

## Structure
- `backend/` Flask API + SQLite + tests
- `frontend/` React (Vite) app
- `doc/` PRD and spec docs
- `infra/` docker-compose stack (PostgreSQL, Qdrant, MinIO, MQ, Redis, Prometheus, Grafana)

## 1) Start Backend
```bash
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python run.py
```

## 2) Start Frontend
```bash
cd frontend
npm install
npm run dev
```

Frontend: `http://localhost:5173`  
Backend: `http://localhost:5000/api/v1`

## 3) One-Click Fullstack Test
```bash
python backend/scripts/run_fullstack_test_suite.py
```

Reports will be generated under `backend/data/reports/`:
- `fullstack_test_report_<timestamp>.json`
- `fullstack_test_report_<timestamp>.md`
- `backend_junit_<timestamp>.xml`
- `frontend_junit_<timestamp>.xml`

Failure injection drill:
```bash
python backend/scripts/run_test_failure_drill.py --strict
```

Frontend E2E smoke:
```bash
cd frontend
npx playwright install chromium
npm run test:e2e:ci
```

Frontend coverage gate:
```bash
cd frontend
npm run test:coverage
```

## Optional Infra Stack
```bash
cd infra
docker compose up -d
```
