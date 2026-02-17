from .evidence import evidence_bp
from .external_ingest import external_ingest_bp
from .feedback import feedback_bp
from .health import health_bp
from .ingest import ingest_bp
from .metrics import metrics_bp
from .notifications import notifications_bp
from .proposals import proposal_bp
from .query import query_bp
from .route_options import route_options_bp
from .score import score_bp
from .tasks import tasks_bp
from .trend import trend_bp

ALL_BLUEPRINTS = [
    health_bp,
    ingest_bp,
    notifications_bp,
    metrics_bp,
    query_bp,
    route_options_bp,
    evidence_bp,
    external_ingest_bp,
    score_bp,
    proposal_bp,
    trend_bp,
    feedback_bp,
    tasks_bp,
]
