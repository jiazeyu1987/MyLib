# Frontend (React + Vite)

## Run
```bash
cd frontend
npm install
npm run dev
```

## Test
```bash
cd frontend
npm run test
npm run test:ci
npm run test:coverage
npm run test:e2e
npm run test:e2e:ci
```

`test:ci` will output JUnit report to `../backend/data/reports/frontend_junit.xml`.
`test:coverage` will enforce thresholds in `vite.config.js` and output coverage + JUnit report.
`test:e2e:ci` will output JUnit report to `../backend/data/reports/frontend_e2e_junit.xml`.

## API
- Default API base: `http://localhost:5000/api/v1`
- Override with env:
  - `VITE_API_BASE_URL=http://your-host/api/v1`
