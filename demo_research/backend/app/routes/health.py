from flask import Blueprint

from ..services.api_response import success_response
from ..services.dependency_status_service import get_dependency_status

health_bp = Blueprint("health", __name__)


@health_bp.get("/health")
def health():
    return success_response({"status": "ok", "dependencies": get_dependency_status()})
