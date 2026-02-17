from __future__ import annotations

from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest


REQUEST_COUNT = Counter(
    "rnd_api_request_total",
    "Total API requests",
    ["method", "path", "status_code"],
)
REQUEST_LATENCY = Histogram(
    "rnd_api_request_latency_seconds",
    "API request latency in seconds",
    ["method", "path"],
    buckets=(0.01, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60),
)
COST_TOTAL = Counter(
    "rnd_api_cost_total",
    "Estimated cost accumulation",
    ["currency", "model_strategy"],
)


def record_prometheus_request(*, method: str, path: str, status_code: int, latency_sec: float) -> None:
    REQUEST_COUNT.labels(method=method, path=path, status_code=str(status_code)).inc()
    REQUEST_LATENCY.labels(method=method, path=path).observe(max(0.0, float(latency_sec)))


def record_prometheus_cost(*, amount: float, currency: str, model_strategy: str) -> None:
    COST_TOTAL.labels(currency=currency or "CNY", model_strategy=model_strategy or "standard").inc(
        max(0.0, float(amount))
    )


def render_prometheus_payload() -> tuple[bytes, str]:
    return generate_latest(), CONTENT_TYPE_LATEST
