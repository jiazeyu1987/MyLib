import json
import subprocess
import sys
from pathlib import Path


def test_run_nfr_steady_state_script_short_window():
    backend_root = Path(__file__).resolve().parents[1]
    out = backend_root / "data" / "reports" / "nfr_steady_state_pytest.json"
    cmd = [
        sys.executable,
        "scripts/run_nfr_steady_state.py",
        "--duration-minutes",
        "0.02",
        "--transport",
        "http_loopback",
        "--concurrency",
        "2",
        "--query-requests-per-round",
        "4",
        "--trend-requests-per-round",
        "2",
        "--proposal-requests-per-round",
        "1",
        "--trend-batch-runs-per-round",
        "1",
        "--trend-batch-topics",
        "10",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["rounds_total"] >= 1
    assert "overall_status" in payload
    assert "summary" in payload
