from __future__ import annotations

import argparse
import json
import os
import platform
import socket
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4


BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPORT_DIR = BACKEND_ROOT / "data" / "reports"


def _load_json(path: Path | None) -> dict:
    if not path or not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _latest_benchmark_report() -> Path | None:
    files = sorted(REPORT_DIR.glob("nfr_*.json"), reverse=True)
    if not files:
        return None
    return files[0]


def _safe_int(raw, default: int = 0) -> int:
    try:
        return int(raw)
    except Exception:
        return default


def _host_memory_gb() -> float | None:
    try:
        import psutil  # type: ignore

        return round(float(psutil.virtual_memory().total) / (1024 ** 3), 2)
    except Exception:
        pass

    try:
        if hasattr(os, "sysconf"):
            pages = os.sysconf("SC_PHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            if pages and page_size:
                return round(float(pages * page_size) / (1024 ** 3), 2)
    except Exception:
        pass
    return None


def _probe_endpoint(raw_url: str, timeout_sec: float = 2.0) -> dict:
    parsed = urlparse(raw_url)
    host = parsed.hostname
    port = parsed.port
    scheme = str(parsed.scheme or "").lower()
    if scheme in {"sqlite", "sqlite+pysqlite"}:
        # Embedded local database has no network endpoint to probe.
        return {"url": raw_url, "ok": True, "skipped": True, "reason": "embedded_local"}
    if not host:
        return {"url": raw_url, "ok": False, "reason": "missing_host"}
    if port is None:
        if scheme in {"http", "ws"}:
            port = 80
        elif scheme in {"https", "wss"}:
            port = 443
        elif scheme in {"postgresql", "postgres", "postgresql+psycopg2", "postgresql+psycopg"}:
            port = 5432
        else:
            port = 0
    if port <= 0:
        return {"url": raw_url, "ok": False, "reason": "unknown_port"}
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(timeout_sec)
    try:
        sock.connect((host, int(port)))
        return {"url": raw_url, "ok": True, "host": host, "port": int(port)}
    except Exception as exc:
        return {"url": raw_url, "ok": False, "host": host, "port": int(port), "reason": str(exc)}
    finally:
        try:
            sock.close()
        except Exception:
            pass


def _collect_dependency_probes(timeout_sec: float = 2.0) -> dict:
    env_keys = [
        "DATABASE_URL",
        "QDRANT_URL",
        "MINIO_ENDPOINT",
        "RABBITMQ_URL",
        "REDIS_URL",
    ]
    targets = []
    for key in env_keys:
        raw = str(os.getenv(key) or "").strip()
        if raw:
            targets.append({"key": key, "url": raw})
    probes = []
    for item in targets:
        result = _probe_endpoint(item["url"], timeout_sec=timeout_sec)
        probes.append({"key": item["key"], **result})
    return {
        "targets_count": len(targets),
        "probes": probes,
        "success_count": sum(1 for item in probes if item.get("ok")),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate NFR environment evidence report.")
    parser.add_argument("--run-id", type=str, default="")
    parser.add_argument("--benchmark-report", type=str, default="")
    parser.add_argument("--execution-env", type=str, default="local")
    parser.add_argument("--model-core", type=str, default="llm-core-v1")
    parser.add_argument("--embedding-model", type=str, default="embedding-v1")
    parser.add_argument("--app-instances", type=int, default=2)
    parser.add_argument("--app-vcpu", type=int, default=4)
    parser.add_argument("--app-ram-gb", type=int, default=8)
    parser.add_argument("--retrieval-instances", type=int, default=2)
    parser.add_argument("--retrieval-vcpu", type=int, default=8)
    parser.add_argument("--retrieval-ram-gb", type=int, default=16)
    parser.add_argument("--db-topology", type=str, default="1-primary-1-replica")
    parser.add_argument("--db-vcpu", type=int, default=8)
    parser.add_argument("--db-ram-gb", type=int, default=32)
    parser.add_argument("--vector-vcpu", type=int, default=8)
    parser.add_argument("--vector-ram-gb", type=int, default=32)
    parser.add_argument("--network-rtt-ms", type=float, default=5.0)
    parser.add_argument("--workload-dau-min", type=int, default=30)
    parser.add_argument("--workload-dau-max", type=int, default=50)
    parser.add_argument("--workload-peak-concurrency", type=int, default=20)
    parser.add_argument("--workload-doc-count", type=int, default=10000)
    parser.add_argument("--workload-chunk-count", type=int, default=300000)
    parser.add_argument("--probe-timeout-sec", type=float, default=2.0)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    run_id = args.run_id.strip() or f"nfr-env-{uuid4().hex[:10]}"
    benchmark_path = Path(args.benchmark_report) if args.benchmark_report else _latest_benchmark_report()
    benchmark = _load_json(benchmark_path)

    env_profile = {
        "execution_env": args.execution_env,
        "app": {"instances": args.app_instances, "vcpu": args.app_vcpu, "ram_gb": args.app_ram_gb},
        "retrieval": {
            "instances": args.retrieval_instances,
            "vcpu": args.retrieval_vcpu,
            "ram_gb": args.retrieval_ram_gb,
        },
        "database": {"topology": args.db_topology, "vcpu": args.db_vcpu, "ram_gb": args.db_ram_gb},
        "vector": {"vcpu": args.vector_vcpu, "ram_gb": args.vector_ram_gb},
        "models": {"core": args.model_core, "embedding": args.embedding_model},
        "network_rtt_ms": args.network_rtt_ms,
    }
    workload_profile = {
        "dau_min": args.workload_dau_min,
        "dau_max": args.workload_dau_max,
        "peak_concurrency": args.workload_peak_concurrency,
        "doc_count": args.workload_doc_count,
        "chunk_count": args.workload_chunk_count,
    }

    measured_env = {
        "platform": platform.platform(),
        "python_version": platform.python_version(),
        "host_cpu_count": _safe_int(os.cpu_count(), 0),
        "host_memory_gb": _host_memory_gb(),
    }
    dependency_probe = _collect_dependency_probes(timeout_sec=max(0.5, float(args.probe_timeout_sec)))

    benchmark_config = benchmark.get("config") if isinstance(benchmark.get("config"), dict) else {}
    benchmark_transport = str(benchmark_config.get("transport") or "")
    benchmark_concurrency = _safe_int(benchmark_config.get("concurrency"), 0)
    benchmark_query_requests = _safe_int(benchmark_config.get("query_requests"), 0)

    checks = {
        "benchmark_present": bool(benchmark),
        "benchmark_pass": str(benchmark.get("overall_status") or "") == "pass",
        "env_profile_measured": measured_env.get("host_cpu_count", 0) > 0 and measured_env.get("host_memory_gb") is not None,
        "dependency_probe_executed": dependency_probe.get("targets_count", 0) == 0
        or dependency_probe.get("success_count", 0) > 0,
        "benchmark_load_declared": benchmark_concurrency >= 1 and benchmark_query_requests >= 1,
        "benchmark_transport_network": benchmark_transport in {"http", "http_loopback"},
    }
    status = "pass" if all(checks.values()) else "fail"

    report = {
        "run_id": run_id,
        "status": status,
        "checks": checks,
        "benchmark_source": str(benchmark_path) if benchmark_path else None,
        "benchmark_overall_status": benchmark.get("overall_status"),
        "benchmark_config": benchmark_config,
        "environment_profile": env_profile,
        "environment_measured": measured_env,
        "workload_profile": workload_profile,
        "dependency_probe": dependency_probe,
        "spec_reference": "doc/spec/04_非功能需求规格_NFR.md#2-测试环境前提",
    }

    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    output_path = Path(args.output) if args.output else REPORT_DIR / f"nfr_environment_{run_id}.json"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
