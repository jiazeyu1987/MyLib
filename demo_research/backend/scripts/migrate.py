from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description="Alembic migration helper.")
    parser.add_argument("action", choices=["upgrade", "downgrade", "current", "history"])
    parser.add_argument("--revision", type=str, default="head")
    args = parser.parse_args()

    if args.action in {"upgrade", "downgrade"}:
        cmd = [sys.executable, "-m", "alembic", args.action, args.revision]
    else:
        cmd = [sys.executable, "-m", "alembic", args.action]

    proc = subprocess.run(cmd, cwd=str(BACKEND_ROOT))
    return int(proc.returncode)


if __name__ == "__main__":
    raise SystemExit(main())
