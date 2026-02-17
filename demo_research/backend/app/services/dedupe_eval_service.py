from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from ..extensions import db
from ..models import DedupeEvalRecord
from .ingest_service import document_signature


DEFAULT_DATASET_PATH = Path(__file__).resolve().parents[3] / "doc" / "spec" / "assets" / "dedupe_eval_dataset.json"


def _safe_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", ""))
    except ValueError:
        return None


def _predict_duplicate(left: dict, right: dict) -> bool:
    l_title = str(left.get("title") or "").strip()
    l_summary = str(left.get("summary") or "").strip()
    l_published = _safe_datetime(left.get("published_at"))

    r_title = str(right.get("title") or "").strip()
    r_summary = str(right.get("summary") or "").strip()
    r_published = _safe_datetime(right.get("published_at"))

    if not l_title or not r_title:
        return False

    # Same normalized signature means a duplicate by the same policy used in ingest.
    l_sig = document_signature(l_title, l_summary, l_published)
    r_sig = document_signature(r_title, r_summary, r_published)
    if l_sig == r_sig:
        return True

    # Relaxed heuristic: same title + highly-overlapped summaries.
    if l_title.lower() == r_title.lower():
        l_set = {x for x in l_summary.lower().split() if x}
        r_set = {x for x in r_summary.lower().split() if x}
        if l_set and r_set:
            overlap = len(l_set & r_set) / max(1, len(l_set | r_set))
            return overlap >= 0.5
    return False


def _safe_ratio(num: float, den: float) -> float:
    if den <= 0:
        return 0.0
    return round(num / den, 4)


def _calc_f1(precision: float, recall: float) -> float:
    if precision <= 0 or recall <= 0:
        return 0.0
    return round(2 * precision * recall / (precision + recall), 4)


def _load_dataset(dataset_path: Path | None = None) -> dict:
    path = dataset_path or DEFAULT_DATASET_PATH
    if not path.exists():
        return {"dataset_id": "missing", "pairs": []}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"dataset_id": "broken", "pairs": []}
    return {
        "dataset_id": str(payload.get("dataset_id") or path.stem),
        "pairs": list(payload.get("pairs") or []),
    }


def evaluate_dedupe_dataset(dataset_path: Path | None = None) -> dict:
    dataset = _load_dataset(dataset_path)
    run_id = f"dedupe-{uuid4().hex[:10]}"
    pairs = dataset.get("pairs", [])

    tp = tn = fp = fn = 0
    for item in pairs:
        left = item.get("left") or {}
        right = item.get("right") or {}
        expected = bool(item.get("is_duplicate"))
        predicted = _predict_duplicate(left, right)
        if expected and predicted:
            tp += 1
        elif (not expected) and (not predicted):
            tn += 1
        elif (not expected) and predicted:
            fp += 1
        else:
            fn += 1

    total = len(pairs)
    accuracy = _safe_ratio(tp + tn, total)
    precision = _safe_ratio(tp, tp + fp)
    recall = _safe_ratio(tp, tp + fn)
    f1 = _calc_f1(precision, recall)

    record = DedupeEvalRecord(
        run_id=run_id,
        dataset_id=str(dataset.get("dataset_id") or ""),
        total_pairs=total,
        tp=tp,
        tn=tn,
        fp=fp,
        fn=fn,
        accuracy=accuracy,
        precision=precision,
        recall=recall,
        f1=f1,
        detail_json={"dataset_path": str(dataset_path or DEFAULT_DATASET_PATH)},
    )
    db.session.add(record)
    db.session.commit()

    return {
        "run_id": run_id,
        "dataset_id": record.dataset_id,
        "total_pairs": total,
        "metrics": {
            "accuracy": accuracy,
            "precision": precision,
            "recall": recall,
            "f1": f1,
            "tp": tp,
            "tn": tn,
            "fp": fp,
            "fn": fn,
        },
    }


def get_latest_dedupe_summary(window_days: int = 30) -> dict:
    lower = datetime.now() - timedelta(days=max(1, int(window_days)))
    records = DedupeEvalRecord.query.filter(DedupeEvalRecord.created_at >= lower).all()
    if not records:
        return {
            "window_days": window_days,
            "runs": 0,
            "accuracy_avg": None,
            "precision_avg": None,
            "recall_avg": None,
            "f1_avg": None,
            "latest_run": None,
        }
    latest = max(records, key=lambda x: x.created_at or datetime.min)
    return {
        "window_days": window_days,
        "runs": len(records),
        "accuracy_avg": round(sum(float(r.accuracy) for r in records) / len(records), 4),
        "precision_avg": round(sum(float(r.precision) for r in records) / len(records), 4),
        "recall_avg": round(sum(float(r.recall) for r in records) / len(records), 4),
        "f1_avg": round(sum(float(r.f1) for r in records) / len(records), 4),
        "latest_run": {
            "run_id": latest.run_id,
            "dataset_id": latest.dataset_id,
            "created_at": latest.created_at.isoformat() + "Z" if latest.created_at else None,
            "accuracy": float(latest.accuracy),
            "precision": float(latest.precision),
            "recall": float(latest.recall),
            "f1": float(latest.f1),
            "total_pairs": int(latest.total_pairs),
        },
    }
