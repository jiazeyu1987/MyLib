from __future__ import annotations

import time
from collections import defaultdict, deque
from threading import Lock


_WINDOW_SEC = 60
_LIMIT_PER_WINDOW = 180
_history: dict[str, deque[float]] = defaultdict(deque)
_lock = Lock()


def is_rate_limited(client_id: str, *, limit: int = _LIMIT_PER_WINDOW, window: int = _WINDOW_SEC) -> bool:
    now = time.time()
    with _lock:
        bucket = _history[client_id]
        while bucket and now - bucket[0] > window:
            bucket.popleft()
        if len(bucket) >= limit:
            return True
        bucket.append(now)
        return False
