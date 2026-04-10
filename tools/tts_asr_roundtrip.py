#!/usr/bin/env python3
from __future__ import annotations

import argparse
import audioop
import base64
import hashlib
import importlib
import importlib.util
import io
import json
import os
import re
import secrets
import socket
import ssl
import sqlite3
import string
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Any


SCRIPT_PATH = Path(__file__).resolve()
MYLIB_ROOT = SCRIPT_PATH.parents[1]
RAGINT_ROOT = Path(r"D:\ProjectPackage\RagInt")
ARTIFACTS_ROOT = MYLIB_ROOT / "artifacts" / "tts_asr_roundtrip"

CLIENT_ID = "tts_asr_roundtrip_harness"
CURRENT_TTS_PROVIDER = "current"
DEFAULT_TTS_PROVIDER = CURRENT_TTS_PROVIDER
CURRENT_ASR_PROVIDER = "current"
DEFAULT_ASR_PROVIDER = CURRENT_ASR_PROVIDER
TARGET_SAMPLE_RATE = 16000
TARGET_CHANNELS = 1
TARGET_SAMPLE_WIDTH = 2
VOICEKIT_FRAME_MS = 20
STARTUP_TIMEOUT_S = 90.0
HTTP_TIMEOUT_S = 60.0
ASR_FINAL_TIMEOUT_S = 45.0
DEFAULT_ASR_MIN_RECORD_MS = 900
DEFAULT_ASR_STOP_GRACE_MS = 480
DEFAULT_ASR_FINAL_WAIT_MS = 1500
DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY = "keep_partial"
GLOBAL_SCOPE_ID = "single_user"

SENTENCES = [
    "你好。",
    "请开始讲解下一站。",
    "今天的温度是二十三点五摄氏度。",
    "请把CPU、GPU和AI模型的区别简单说明一下。",
    "我想了解北京中轴线和上海外滩在城市文化展示上的不同。",
    "如果观众临时打断讲解并提出新的问题，系统应该先暂停当前播报，再继续处理新的语音输入。",
    "这套设备支持连续工作八小时，推荐电压为二百二十伏，异常情况下请在三分钟内完成断电检查。",
    "展台左侧的白色样机是二零二四年发布的工程版，右侧黑色样机是面向量产验证的第二代原型机。",
    "请记录一下，订单编号ABC12345，预计到货时间是四月二十五日下午三点半。",
    "如果我们把语音合成的结果重新送回语音识别，理想情况下应该尽量保持原句含义、数字和专有名词不发生明显漂移。",
]

KNOWN_PROPER_NOUNS = [
    "北京中轴线",
    "上海外滩",
]

REQUIRED_SETTING_KEYS = [
    "saucWsUrl",
    "saucResourceId",
    "saucAppKey",
    "saucAccessKey",
]

ALLOWED_TTS_PROVIDER_TYPES = {"sovtts1", "sovtts2", "modelscope", "flash", "sapi", "edge"}
FLASH_VOICE_OPTIONS = {"longanyang", "longanhuan"}
ALLOWED_TTS_FETCH_CONCURRENCY = {2, 4, 6, 8, 10}

PUNCT_TABLE = str.maketrans("", "", string.whitespace + string.punctuation + "，。！？；：、（）【】《》“”‘’…")


@dataclass
class CaseResult:
    index: int
    sentence: str
    normalized_source_text: str
    request_id: str = ""
    tts_requested_provider: str = ""
    tts_requested_voice: str = ""
    tts_observed_provider: str = ""
    tts_observed_fallback_provider: str = ""
    tts_log_notes: list[str] | None = None
    tts_raw_audio_spec: dict[str, Any] | None = None
    normalized_audio_spec: dict[str, Any] | None = None
    asr_raw_text: str = ""
    asr_normalized_text: str = ""
    raw_exact_match: bool = False
    normalized_exact_match: bool = False
    levenshtein_distance: int | None = None
    levenshtein_char_accuracy: float | None = None
    diff_tags: list[str] | None = None
    tts_elapsed_s: float | None = None
    asr_final_elapsed_s: float | None = None
    raw_tts_wav_path: str | None = None
    normalized_wav_path: str | None = None
    asr_events: list[dict[str, Any]] | None = None
    status: str = "pending"
    error: str | None = None


class BlockedRunError(RuntimeError):
    """Raised when shared preconditions fail and the full run must stop."""


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run TTS -> ASR roundtrip validation against RagInt backend.")
    parser.add_argument(
        "--tts-provider",
        choices=[CURRENT_TTS_PROVIDER, "sovtts1", "sovtts2", "modelscope", "flash", "sapi", "edge"],
        default=DEFAULT_TTS_PROVIDER,
        help="TTS path to validate. 'current' follows RagInt app_settings.ttsMode.",
    )
    parser.add_argument(
        "--asr-provider",
        choices=[CURRENT_ASR_PROVIDER, "sauc_ws", "voicekit_ws"],
        default=DEFAULT_ASR_PROVIDER,
        help="ASR path to validate. 'current' follows RagInt app_settings.asrProviderType.",
    )
    return parser.parse_args()


def ensure_ragint_import_path() -> None:
    repo = str(RAGINT_ROOT)
    if repo not in sys.path:
        sys.path.insert(0, repo)


def load_backend_helpers():
    ensure_ragint_import_path()
    patch_wav_header_sizes = importlib.import_module("backend.services.audio_utils").patch_wav_header_sizes
    normalize_question = importlib.import_module("backend.services.question_normalizer").normalize_question
    return patch_wav_header_sizes, normalize_question


def now_run_id() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def json_dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def write_json(path: Path, data: Any) -> None:
    path.write_text(json_dumps(data) + "\n", encoding="utf-8")


def write_text(path: Path, content: str) -> None:
    path.write_text(content, encoding="utf-8")


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def module_available(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def mask_secret(value: str) -> str:
    text = str(value or "")
    if not text:
        return ""
    if len(text) <= 6:
        return "*" * len(text)
    return f"{text[:3]}***{text[-3:]}"


def print_step(message: str) -> None:
    print(f"[roundtrip] {message}", flush=True)


def install_package(spec: str, *, cwd: Path) -> None:
    print_step(f"Installing missing dependency: {spec}")
    cmd = [sys.executable, "-m", "pip", "install", spec]
    proc = subprocess.run(
        cmd,
        cwd=str(cwd),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if proc.returncode != 0:
        raise BlockedRunError(f"pip_install_failed:{spec}\n{proc.stdout[-800:]}")


def ensure_runtime_dependencies(*, asr_provider: str) -> list[str]:
    actions: list[str] = []
    if asr_provider == "sauc_ws":
        if not module_available("flask_sock"):
            install_package("Flask-Sock>=0.7.0", cwd=RAGINT_ROOT)
            actions.append("installed:Flask-Sock>=0.7.0")
        if not module_available("simple_websocket"):
            install_package("simple-websocket>=1.0.0", cwd=RAGINT_ROOT)
            actions.append("installed:simple-websocket>=1.0.0")
        if not module_available("aiohttp"):
            install_package("aiohttp>=3.9.0", cwd=RAGINT_ROOT)
            actions.append("installed:aiohttp>=3.9.0")
    elif asr_provider == "voicekit_ws":
        if not module_available("dashscope"):
            install_package("dashscope", cwd=RAGINT_ROOT)
            actions.append("installed:dashscope")
    return actions


def http_get_json(url: str, *, timeout_s: float = HTTP_TIMEOUT_S) -> dict[str, Any]:
    req = urllib.request.Request(url=url, method="GET")
    req.add_header("Accept", "application/json")
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        body = resp.read()
    return json.loads(body.decode("utf-8"))


def http_post_json_for_bytes(
    url: str,
    payload: dict[str, Any],
    *,
    timeout_s: float = HTTP_TIMEOUT_S,
    headers: dict[str, str] | None = None,
) -> tuple[bytes, dict[str, str]]:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url=url, data=body, method="POST")
    req.add_header("Content-Type", "application/json; charset=utf-8")
    req.add_header("Accept", "audio/wav, application/octet-stream, application/json")
    for key, value in (headers or {}).items():
        req.add_header(key, value)
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        content = resp.read()
        resp_headers = {str(k): str(v) for k, v in resp.headers.items()}
    return content, resp_headers


def wait_for_backend_ready(base_url: str, proc: subprocess.Popen[bytes], *, timeout_s: float) -> None:
    deadline = time.monotonic() + timeout_s
    last_error = ""
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise BlockedRunError(f"backend_exited_early:returncode={proc.returncode}")
        try:
            http_get_json(f"{base_url}/api/app_settings", timeout_s=3.0)
            return
        except Exception as exc:  # pragma: no cover - startup polling
            last_error = str(exc)
            time.sleep(0.5)
    raise BlockedRunError(f"backend_startup_timeout:last_error={last_error}")


def start_backend(run_dir: Path, *, port: int, asr_provider: str) -> tuple[subprocess.Popen[bytes], Any, str]:
    env = os.environ.copy()
    env["RAGINT_DEBUG"] = "0"
    env["RAGINT_HOST"] = "127.0.0.1"
    env["RAGINT_PORT"] = str(port)
    env["PYTHONUTF8"] = "1"
    if asr_provider == "voicekit_ws":
        env["RAGINT_REQUIRE_VOICEKIT"] = "1"
    log_file = (run_dir / "backend.log").open("wb")
    proc = subprocess.Popen(
        [sys.executable, "-u", "backend/app.py"],
        cwd=str(RAGINT_ROOT),
        stdout=log_file,
        stderr=subprocess.STDOUT,
        env=env,
    )
    base_url = f"http://127.0.0.1:{port}"
    wait_for_backend_ready(base_url, proc, timeout_s=STARTUP_TIMEOUT_S)
    return proc, log_file, base_url


def stop_backend(proc: subprocess.Popen[bytes] | None, log_file: Any | None) -> None:
    if proc is not None and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
    if log_file is not None:
        log_file.close()


def parse_app_settings(payload: dict[str, Any]) -> dict[str, Any]:
    settings = payload.get("settings")
    if not isinstance(settings, dict):
        raise BlockedRunError("app_settings_response_missing_settings_dict")
    return settings


def normalize_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value or "").strip().lower()
    if not text:
        return default
    if text in {"1", "true", "yes", "on"}:
        return True
    if text in {"0", "false", "no", "off"}:
        return False
    return default


def normalize_int(value: Any, fallback: int, *, min_value: int, max_value: int) -> int:
    try:
        number = int(round(float(value)))
    except Exception:
        return fallback
    return max(min_value, min(max_value, number))


def normalize_float(value: Any, fallback: float, *, min_value: float, max_value: float) -> float:
    try:
        number = float(value)
    except Exception:
        return fallback
    return max(min_value, min(max_value, number))


def normalize_asr_provider_type(value: Any, default: str = "") -> str:
    text = str(value or "").strip().lower()
    if text in {"sauc_ws", "voicekit_ws"}:
        return text
    return str(default or "").strip().lower()


def normalize_tts_provider_type(value: Any, default: str = "modelscope") -> str:
    text = str(value or default).strip().lower()
    if text == "online":
        return "modelscope"
    if text == "local":
        return "sovtts1"
    if text in ALLOWED_TTS_PROVIDER_TYPES:
        return text
    return str(default or "").strip().lower()


def normalize_asr_final_timeout_strategy(value: Any) -> str:
    text = str(value or DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY).strip().lower()
    if text in {"keep_partial", "keep_input", "clear_input"}:
        return text
    return DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY


def normalize_tts_fetch_concurrency(value: Any) -> int:
    try:
        number = int(round(float(value)))
    except Exception:
        return 4
    return number if number in ALLOWED_TTS_FETCH_CONCURRENCY else 4


def resolve_sauc_chunk_ms(value: Any) -> int:
    return normalize_int(value, 200, min_value=100, max_value=200)


def load_local_app_settings_snapshot() -> dict[str, Any]:
    db_path = RAGINT_ROOT / "backend" / "data" / "app_settings.db"
    if not db_path.exists():
        return {}

    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT settings_json FROM app_settings WHERE scope_id = ? LIMIT 1",
            (GLOBAL_SCOPE_ID,),
        ).fetchone()
        if not row:
            row = conn.execute(
                "SELECT settings_json FROM app_settings ORDER BY updated_at_ms DESC LIMIT 1"
            ).fetchone()
    finally:
        conn.close()

    if not row or not row[0]:
        return {}
    try:
        loaded = json.loads(str(row[0]))
    except Exception:
        return {}
    return loaded if isinstance(loaded, dict) else {}


def load_local_ragflow_config_snapshot() -> dict[str, Any]:
    db_path = RAGINT_ROOT / "backend" / "data" / "ragflow_config.db"
    if not db_path.exists():
        return {}

    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT config_json FROM ragflow_config WHERE scope_id = ? LIMIT 1",
            ("global",),
        ).fetchone()
    finally:
        conn.close()

    if not row or not row[0]:
        return {}
    try:
        loaded = json.loads(str(row[0]))
    except Exception:
        return {}
    return loaded if isinstance(loaded, dict) else {}


def resolve_requested_asr_provider(requested_provider: str, settings: dict[str, Any]) -> str:
    requested = normalize_asr_provider_type(requested_provider, default=DEFAULT_ASR_PROVIDER)
    if requested and requested != CURRENT_ASR_PROVIDER:
        return requested
    resolved = normalize_asr_provider_type(settings.get("asrProviderType"))
    if not resolved:
        raise BlockedRunError("current_asr_provider_missing_in_app_settings")
    return resolved


def normalize_sauc_ws_url(ws_url: Any, *, enable_nonstream: bool) -> str:
    text = str(ws_url or "").strip()
    if not text:
        return ""
    if enable_nonstream:
        return text
    return text.replace("/bigmodel_nostream", "/bigmodel")


def resolve_requested_tts_config(requested_provider: str, settings: dict[str, Any]) -> dict[str, Any]:
    requested = str(requested_provider or DEFAULT_TTS_PROVIDER).strip().lower() or DEFAULT_TTS_PROVIDER
    resolved = normalize_tts_provider_type(requested, default="modelscope")
    if requested == CURRENT_TTS_PROVIDER:
        resolved = normalize_tts_provider_type(settings.get("ttsMode"), default="")
        if not resolved:
            raise BlockedRunError("current_tts_provider_missing_in_app_settings")

    voice = ""
    if resolved in {"modelscope", "flash"}:
        voice = str(settings.get("modelscopeVoice") or "").strip()
        if resolved == "flash" and voice not in FLASH_VOICE_OPTIONS:
            voice = "longanyang"

    return {
        "requested_provider": requested,
        "resolved_provider": resolved,
        "voice": voice,
        "playback_speed": normalize_float(settings.get("ttsSpeed"), 1.0, min_value=0.5, max_value=3.0),
        "fetch_concurrency": normalize_tts_fetch_concurrency(settings.get("ttsFetchConcurrency")),
        "send_tts_speed": False,
        "report_label": f"{requested}({resolved})" if requested == CURRENT_TTS_PROVIDER else resolved,
    }


def summarize_settings(settings: dict[str, Any]) -> dict[str, Any]:
    segment_duration_ms = normalize_int(settings.get("saucSegmentDurationMs"), 200, min_value=50, max_value=1000)
    return {
        "ttsMode": normalize_tts_provider_type(settings.get("ttsMode"), default="modelscope"),
        "modelscopeVoice": str(settings.get("modelscopeVoice") or "").strip(),
        "ttsSpeed": normalize_float(settings.get("ttsSpeed"), 1.0, min_value=0.5, max_value=3.0),
        "ttsFetchConcurrency": normalize_tts_fetch_concurrency(settings.get("ttsFetchConcurrency")),
        "asrProviderType": normalize_asr_provider_type(settings.get("asrProviderType")),
        "asrMinRecordMs": normalize_int(
            settings.get("asrMinRecordMs"),
            DEFAULT_ASR_MIN_RECORD_MS,
            min_value=200,
            max_value=10000,
        ),
        "asrStopGraceMs": normalize_int(
            settings.get("asrStopGraceMs"),
            DEFAULT_ASR_STOP_GRACE_MS,
            min_value=0,
            max_value=5000,
        ),
        "asrFinalWaitMs": normalize_int(
            settings.get("asrFinalWaitMs"),
            DEFAULT_ASR_FINAL_WAIT_MS,
            min_value=200,
            max_value=10000,
        ),
        "asrFinalTimeoutStrategy": normalize_asr_final_timeout_strategy(settings.get("asrFinalTimeoutStrategy")),
        "saucWsUrl": str(settings.get("saucWsUrl") or "").strip(),
        "saucResourceId": str(settings.get("saucResourceId") or "").strip(),
        "saucAppKey_present": bool(str(settings.get("saucAppKey") or "").strip()),
        "saucAccessKey_present": bool(str(settings.get("saucAccessKey") or "").strip()),
        "saucAppKey_masked": mask_secret(str(settings.get("saucAppKey") or "").strip()),
        "saucAccessKey_masked": mask_secret(str(settings.get("saucAccessKey") or "").strip()),
        "saucModelName": str(settings.get("saucModelName") or "").strip(),
        "saucSegmentDurationMs": segment_duration_ms,
        "saucChunkMs": resolve_sauc_chunk_ms(segment_duration_ms),
        "saucEnableItn": normalize_bool(settings.get("saucEnableItn"), True),
        "saucEnablePunc": normalize_bool(settings.get("saucEnablePunc"), True),
        "saucEnableDdc": normalize_bool(settings.get("saucEnableDdc"), True),
        "saucShowUtterances": normalize_bool(settings.get("saucShowUtterances"), True),
        "saucEnableNonstream": normalize_bool(settings.get("saucEnableNonstream"), False),
    }


def validate_settings(settings: dict[str, Any], *, expected_provider: str) -> dict[str, Any]:
    provider = normalize_asr_provider_type(settings.get("asrProviderType"))
    if provider != expected_provider:
        raise BlockedRunError(f"asr_provider_mismatch:expected={expected_provider},actual={provider or '<empty>'}")
    missing = [key for key in REQUIRED_SETTING_KEYS if not str(settings.get(key) or "").strip()]
    if missing:
        raise BlockedRunError(f"sauc_settings_missing:{','.join(missing)}")
    return summarize_settings(settings)


def validate_health(payload: dict[str, Any]) -> dict[str, Any]:
    sauc_proxy = payload.get("sauc_proxy")
    if not isinstance(sauc_proxy, dict):
        raise BlockedRunError("sauc_health_response_missing_sauc_proxy")
    if bool(sauc_proxy.get("flask_debug")):
        raise BlockedRunError("sauc_health_failed:flask_debug")
    required_true = [
        "registered",
        "flask_sock_available",
        "aiohttp_available",
        "simple_websocket_available",
        "receive_timeout_supported",
    ]
    failed = [key for key in required_true if bool(sauc_proxy.get(key)) is not True]
    if failed:
        raise BlockedRunError(f"sauc_health_failed:{','.join(failed)}")
    return sauc_proxy


def build_sauc_start_config(settings: dict[str, Any]) -> dict[str, Any]:
    enable_nonstream = normalize_bool(settings.get("saucEnableNonstream"), False)
    segment_duration_ms = normalize_int(settings.get("saucSegmentDurationMs"), 200, min_value=50, max_value=1000)
    return {
        "ws_url": normalize_sauc_ws_url(settings.get("saucWsUrl"), enable_nonstream=enable_nonstream),
        "resource_id": str(settings.get("saucResourceId") or "").strip(),
        "app_key": str(settings.get("saucAppKey") or "").strip(),
        "access_key": str(settings.get("saucAccessKey") or "").strip(),
        "model_name": str(settings.get("saucModelName") or "bigmodel").strip() or "bigmodel",
        "seg_duration_ms": segment_duration_ms,
        "chunk_ms": resolve_sauc_chunk_ms(segment_duration_ms),
        "min_record_ms": normalize_int(
            settings.get("asrMinRecordMs"),
            DEFAULT_ASR_MIN_RECORD_MS,
            min_value=200,
            max_value=10000,
        ),
        "stop_grace_ms": normalize_int(
            settings.get("asrStopGraceMs"),
            DEFAULT_ASR_STOP_GRACE_MS,
            min_value=0,
            max_value=5000,
        ),
        "final_wait_ms": normalize_int(
            settings.get("asrFinalWaitMs"),
            DEFAULT_ASR_FINAL_WAIT_MS,
            min_value=200,
            max_value=10000,
        ),
        "final_timeout_strategy": normalize_asr_final_timeout_strategy(settings.get("asrFinalTimeoutStrategy")),
        "enable_itn": normalize_bool(settings.get("saucEnableItn"), True),
        "enable_punc": normalize_bool(settings.get("saucEnablePunc"), True),
        "enable_ddc": normalize_bool(settings.get("saucEnableDdc"), True),
        "show_utterances": normalize_bool(settings.get("saucShowUtterances"), True),
        "enable_nonstream": enable_nonstream,
    }


def load_voicekit_runtime_summary() -> dict[str, Any]:
    cfg = load_local_ragflow_config_snapshot()
    asr_dashscope = (cfg.get("asr") or {}).get("dashscope") or {}
    tts_bailian = (cfg.get("tts") or {}).get("bailian") or {}
    effective_api_key = (
        str(asr_dashscope.get("api_key") or "").strip()
        or str(os.environ.get("DASHSCOPE_API_KEY") or "").strip()
        or str(tts_bailian.get("api_key") or "").strip()
        or str(os.environ.get("BAILIAN_API_KEY") or "").strip()
    )
    return {
        "voicekit_route": "/voicekit/ws/asr",
        "asr_voicekit_available": module_available("asr_voicekit"),
        "dashscope_available": module_available("dashscope"),
        "dashscope_api_key_present": bool(effective_api_key),
        "dashscope_api_key_masked": mask_secret(effective_api_key),
        "dashscope_model": str(asr_dashscope.get("model") or "").strip() or "paraformer-realtime-v2",
        "dashscope_ws_url": str(asr_dashscope.get("ws_url") or asr_dashscope.get("dashscope_ws_url") or "").strip(),
        "tts_bailian_api_key_present": bool(
            str(tts_bailian.get("api_key") or "").strip() or str(os.environ.get("BAILIAN_API_KEY") or "").strip()
        ),
    }


def load_tts_runtime_summary() -> dict[str, Any]:
    cfg = load_local_ragflow_config_snapshot()
    tts_cfg = cfg.get("tts") or {}
    bailian_cfg = (tts_cfg.get("bailian") or {}) if isinstance(tts_cfg, dict) else {}
    edge_cfg = (tts_cfg.get("edge") or {}) if isinstance(tts_cfg, dict) else {}

    bailian_api_key = (
        str(bailian_cfg.get("api_key") or "").strip()
        or str(os.environ.get("BAILIAN_API_KEY") or "").strip()
    )
    bailian_voice = (
        str(bailian_cfg.get("voice") or "").strip()
        or str(os.environ.get("BAILIAN_TTS_VOICE") or "").strip()
    )
    bailian_model = (
        str(bailian_cfg.get("model") or "").strip()
        or str(os.environ.get("BAILIAN_TTS_MODEL") or "").strip()
    )
    raw_bailian_speech_rate = (
        bailian_cfg.get("speech_rate")
        if str(bailian_cfg.get("speech_rate") or "").strip()
        else os.environ.get("BAILIAN_TTS_SPEECH_RATE")
    )

    return {
        "ttsBailianApiKeyPresent": bool(bailian_api_key),
        "ttsBailianApiKeyMasked": mask_secret(bailian_api_key),
        "ttsBailianVoice": bailian_voice,
        "ttsBailianModel": bailian_model,
        "ttsBailianSpeechRate": normalize_float(raw_bailian_speech_rate, 1.0, min_value=0.5, max_value=2.0),
        "edgeTtsAvailable": module_available("edge_tts"),
        "dashscopeSdkAvailable": module_available("dashscope"),
        "edgeVoice": str(edge_cfg.get("voice") or "").strip(),
        "edgeOutputFormat": str(edge_cfg.get("output_format") or "").strip(),
    }


def validate_voicekit_runtime(summary: dict[str, Any]) -> dict[str, Any]:
    if not summary.get("dashscope_available"):
        raise BlockedRunError("dashscope_sdk_missing")
    if not summary.get("asr_voicekit_available"):
        raise BlockedRunError("voicekit_backend_missing:install_built_asr_voicekit_wheel_first")
    if not summary.get("dashscope_api_key_present"):
        raise BlockedRunError("dashscope_api_key_missing:need_asr.dashscope.api_key_or_bailian_api_key")
    return summary


def inspect_wav(audio_bytes: bytes, *, header_patched: bool = False) -> tuple[dict[str, Any], bytes]:
    with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sample_rate = wf.getframerate()
        sample_width = wf.getsampwidth()
        frame_count = wf.getnframes()
        comptype = wf.getcomptype()
        compname = wf.getcompname()
        pcm = wf.readframes(frame_count)
    duration = 0.0
    if sample_rate > 0:
        duration = round(frame_count / float(sample_rate), 4)
    spec = {
        "sample_rate": sample_rate,
        "channels": channels,
        "sample_width_bytes": sample_width,
        "bits_per_sample": sample_width * 8,
        "frame_count": frame_count,
        "duration_sec": duration,
        "byte_length": len(audio_bytes),
        "comptype": comptype,
        "compname": compname,
        "header_patched": bool(header_patched),
    }
    return spec, pcm


def transcode_audio_to_wav_16k_mono(audio_bytes: bytes) -> bytes:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            "pipe:0",
            "-f",
            "wav",
            "-acodec",
            "pcm_s16le",
            "-ac",
            str(TARGET_CHANNELS),
            "-ar",
            str(TARGET_SAMPLE_RATE),
            "pipe:1",
        ],
        input=audio_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        err = (proc.stderr or b"").decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"ffmpeg_transcode_failed rc={proc.returncode} err={err}")
    return bytes(proc.stdout)


def pcm_to_wav_bytes(
    pcm: bytes,
    *,
    sample_rate: int,
    channels: int,
    sample_width: int,
) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(sample_width)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm)
    return out.getvalue()


def normalize_wav_for_asr(audio_bytes: bytes, patch_wav_header_sizes) -> tuple[bytes, dict[str, Any], bytes, dict[str, Any]]:
    fixed_wav, header_patched = patch_wav_header_sizes(audio_bytes)
    try:
        raw_spec, pcm = inspect_wav(fixed_wav, header_patched=header_patched)
    except wave.Error:
        transcoded_wav = transcode_audio_to_wav_16k_mono(fixed_wav)
        raw_spec, pcm = inspect_wav(transcoded_wav, header_patched=False)
        raw_spec["source_transcoded_from_non_wav"] = True
        raw_spec["source_byte_length"] = len(audio_bytes)
        raw_spec["source_signature_hex"] = (audio_bytes[:8] or b"").hex()
        fixed_wav = transcoded_wav
    if str(raw_spec.get("comptype") or "").upper() != "NONE":
        raise RuntimeError(f"unsupported_wav_compression:{raw_spec.get('comptype')}")

    channels = int(raw_spec["channels"])
    sample_rate = int(raw_spec["sample_rate"])
    sample_width = int(raw_spec["sample_width_bytes"])
    work_pcm = pcm

    if channels != TARGET_CHANNELS:
        if channels == 2:
            work_pcm = audioop.tomono(work_pcm, sample_width, 0.5, 0.5)
            channels = 1
        else:
            raise RuntimeError(f"unsupported_channel_count:{channels}")

    if sample_width != TARGET_SAMPLE_WIDTH:
        work_pcm = audioop.lin2lin(work_pcm, sample_width, TARGET_SAMPLE_WIDTH)
        sample_width = TARGET_SAMPLE_WIDTH

    if sample_rate != TARGET_SAMPLE_RATE:
        work_pcm, _ = audioop.ratecv(
            work_pcm,
            sample_width,
            channels,
            sample_rate,
            TARGET_SAMPLE_RATE,
            None,
        )
        sample_rate = TARGET_SAMPLE_RATE

    normalized_wav = pcm_to_wav_bytes(
        work_pcm,
        sample_rate=sample_rate,
        channels=channels,
        sample_width=sample_width,
    )
    normalized_spec, _ = inspect_wav(normalized_wav, header_patched=False)
    return fixed_wav, raw_spec, normalized_wav, normalized_spec


def format_audio_spec(spec: dict[str, Any] | None) -> str:
    if not spec:
        return "-"
    return (
        f"{spec.get('sample_rate')}Hz/"
        f"{spec.get('channels')}ch/"
        f"{spec.get('bits_per_sample')}bit/"
        f"{spec.get('duration_sec')}s"
    )


def strip_punctuation_and_spaces(text: str) -> str:
    return str(text or "").translate(PUNCT_TABLE)


def levenshtein_metrics(reference: str, hypothesis: str) -> dict[str, Any]:
    ref = str(reference or "")
    hyp = str(hypothesis or "")
    rows = len(ref) + 1
    cols = len(hyp) + 1
    dp = [[0] * cols for _ in range(rows)]
    back = [[""] * cols for _ in range(rows)]

    for i in range(1, rows):
        dp[i][0] = i
        back[i][0] = "D"
    for j in range(1, cols):
        dp[0][j] = j
        back[0][j] = "I"

    for i in range(1, rows):
        for j in range(1, cols):
            if ref[i - 1] == hyp[j - 1]:
                dp[i][j] = dp[i - 1][j - 1]
                back[i][j] = "M"
                continue
            deletion = dp[i - 1][j] + 1
            insertion = dp[i][j - 1] + 1
            substitution = dp[i - 1][j - 1] + 1
            best = min(deletion, insertion, substitution)
            dp[i][j] = best
            if best == substitution:
                back[i][j] = "S"
            elif best == deletion:
                back[i][j] = "D"
            else:
                back[i][j] = "I"

    insertions = 0
    deletions = 0
    substitutions = 0
    i = len(ref)
    j = len(hyp)
    while i > 0 or j > 0:
        action = back[i][j]
        if action in {"M", "S"}:
            if action == "S":
                substitutions += 1
            i -= 1
            j -= 1
        elif action == "D":
            deletions += 1
            i -= 1
        elif action == "I":
            insertions += 1
            j -= 1
        else:
            break

    distance = dp[len(ref)][len(hyp)]
    accuracy = max(0.0, 1.0 - (distance / max(1, len(ref))))
    return {
        "distance": distance,
        "accuracy": round(accuracy, 4),
        "insertions": insertions,
        "deletions": deletions,
        "substitutions": substitutions,
    }


def compute_diff_tags(source_text: str, asr_text: str, metrics: dict[str, Any]) -> list[str]:
    source = str(source_text or "")
    hyp = str(asr_text or "")
    tags: list[str] = []

    if not hyp.strip():
        return ["empty_asr"]

    if strip_punctuation_and_spaces(source) == strip_punctuation_and_spaces(hyp) and source != hyp:
        tags.append("punctuation_only")

    digit_pattern = re.compile(r"[0-9零〇一二两三四五六七八九十百千万亿点半]+")
    if digit_pattern.findall(source) != digit_pattern.findall(hyp):
        tags.append("digit_mismatch")

    english_pattern = re.compile(r"[A-Za-z]+[A-Za-z0-9]*")
    if [t.lower() for t in english_pattern.findall(source)] != [t.lower() for t in english_pattern.findall(hyp)]:
        tags.append("english_token_mismatch")

    for phrase in KNOWN_PROPER_NOUNS:
        if phrase in source and phrase not in hyp:
            tags.append("proper_noun_mismatch")
            break

    if metrics.get("insertions", 0) > 0:
        tags.append("insertion")
    if metrics.get("deletions", 0) > 0:
        tags.append("deletion")
    if metrics.get("substitutions", 0) > 0:
        tags.append("substitution")
    return tags


def _build_ws_key() -> str:
    return base64.b64encode(secrets.token_bytes(16)).decode("ascii")


def _expected_accept(key: str) -> str:
    magic = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    digest = hashlib.sha1((key + magic).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def _read_http_response(sock: socket.socket, timeout_s: float) -> tuple[str, dict[str, str], bytes]:
    sock.settimeout(timeout_s)
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > 1024 * 256:
            break
    head, _, rest = data.partition(b"\r\n\r\n")
    lines = head.split(b"\r\n")
    status = lines[0].decode("iso-8859-1", errors="replace") if lines else ""
    headers: dict[str, str] = {}
    for line in lines[1:]:
        if b":" not in line:
            continue
        key, value = line.split(b":", 1)
        headers[key.decode("iso-8859-1").strip().lower()] = value.decode("iso-8859-1").strip()
    return status, headers, rest


def _ws_send_frame(sock: socket.socket, opcode: int, payload: bytes) -> None:
    header = bytearray()
    header.append(0x80 | (opcode & 0x0F))
    length = len(payload)
    if length < 126:
        header.append(0x80 | length)
    elif length <= 0xFFFF:
        header.append(0x80 | 126)
        header.extend(length.to_bytes(2, "big"))
    else:
        header.append(0x80 | 127)
        header.extend(length.to_bytes(8, "big"))
    mask = secrets.token_bytes(4)
    header.extend(mask)
    masked = bytes(byte ^ mask[idx % 4] for idx, byte in enumerate(payload))
    sock.sendall(bytes(header) + masked)


def _ws_recv_frame(sock: socket.socket, timeout_s: float) -> tuple[int, bytes] | None:
    sock.settimeout(timeout_s)
    try:
        b1 = sock.recv(1)
        if not b1:
            return None
        b2 = sock.recv(1)
        if not b2:
            return None
    except socket.timeout:
        return None
    first = b1[0]
    second = b2[0]
    opcode = first & 0x0F
    masked = (second & 0x80) != 0
    length = second & 0x7F
    if length == 126:
        length = int.from_bytes(sock.recv(2), "big")
    elif length == 127:
        length = int.from_bytes(sock.recv(8), "big")
    mask = sock.recv(4) if masked else b""
    payload = b""
    while len(payload) < length:
        chunk = sock.recv(min(4096, length - len(payload)))
        if not chunk:
            break
        payload += chunk
    if masked and mask:
        payload = bytes(byte ^ mask[idx % 4] for idx, byte in enumerate(payload))
    return opcode, payload


def _base_to_ws(base_url: str, path: str) -> str:
    base = str(base_url or "").rstrip("/")
    if base.startswith("https://"):
        return "wss://" + base[8:] + path
    if base.startswith("http://"):
        return "ws://" + base[7:] + path
    return "ws://" + base + path


def read_wav_pcm(audio_bytes: bytes) -> bytes:
    with wave.open(io.BytesIO(audio_bytes), "rb") as wf:
        return wf.readframes(wf.getnframes())


def send_pcm_realtime(
    sock: socket.socket,
    *,
    pcm: bytes,
    chunk_ms: int,
    tail_padding_ms: int = 0,
) -> None:
    frame_ms = max(1, int(chunk_ms))
    chunk_bytes = int(TARGET_SAMPLE_RATE * TARGET_SAMPLE_WIDTH * TARGET_CHANNELS * (frame_ms / 1000.0))
    if chunk_bytes <= 0:
        raise RuntimeError(f"invalid_chunk_bytes:chunk_ms={chunk_ms}")

    for offset in range(0, len(pcm), chunk_bytes):
        chunk = pcm[offset : offset + chunk_bytes]
        if not chunk:
            continue
        _ws_send_frame(sock, 0x2, chunk)
        time.sleep(frame_ms / 1000.0)

    remaining_ms = max(0, int(round(tail_padding_ms)))
    while remaining_ms > 0:
        current_ms = min(frame_ms, remaining_ms)
        silence_bytes = int(TARGET_SAMPLE_RATE * TARGET_SAMPLE_WIDTH * TARGET_CHANNELS * (current_ms / 1000.0))
        if silence_bytes > 0:
            _ws_send_frame(sock, 0x2, b"\x00" * silence_bytes)
        time.sleep(current_ms / 1000.0)
        remaining_ms -= current_ms


def compute_tail_padding_ms(
    *,
    pcm: bytes,
    min_record_ms: int,
    stop_grace_ms: int,
) -> int:
    bytes_per_second = TARGET_SAMPLE_RATE * TARGET_SAMPLE_WIDTH * TARGET_CHANNELS
    audio_duration_ms = int(round((len(pcm) / max(1, bytes_per_second)) * 1000.0))
    hold_padding_ms = max(0, int(min_record_ms) - audio_duration_ms)
    return hold_padding_ms + max(0, int(stop_grace_ms))


def resolve_final_timeout_text(strategy: str, last_partial: str) -> str:
    normalized = normalize_asr_final_timeout_strategy(strategy)
    if normalized == "keep_partial":
        return str(last_partial or "").strip()
    return ""


def run_sauc_asr_roundtrip(
    *,
    base_url: str,
    request_id: str,
    client_id: str,
    config: dict[str, Any],
    normalized_wav: bytes,
) -> dict[str, Any]:
    ws_url = _base_to_ws(
        base_url,
        f"/api/asr/sauc/ws?request_id={urllib.parse.quote(request_id)}&client_id={urllib.parse.quote(client_id)}",
    )
    parsed = urllib.parse.urlparse(ws_url)
    host = parsed.hostname or "127.0.0.1"
    port = int(parsed.port or (443 if parsed.scheme == "wss" else 80))
    path = parsed.path or "/"
    if parsed.query:
        path = f"{path}?{parsed.query}"

    raw_sock = socket.create_connection((host, port), timeout=10.0)
    if parsed.scheme == "wss":
        ctx = ssl.create_default_context()
        sock: socket.socket = ctx.wrap_socket(raw_sock, server_hostname=host)
    else:
        sock = raw_sock

    try:
        key = _build_ws_key()
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        )
        sock.sendall(request.encode("ascii"))
        status, headers, rest = _read_http_response(sock, timeout_s=10.0)
        if not status.startswith("HTTP/1.1 101"):
            body_snippet = rest[:200].decode("utf-8", errors="replace")
            raise RuntimeError(f"ws_handshake_failed:{status}:{body_snippet}")
        if headers.get("sec-websocket-accept", "") != _expected_accept(key):
            raise RuntimeError("ws_handshake_accept_mismatch")

        start_message = {
            "type": "start",
            "request_id": request_id,
            "client_id": client_id,
            "config": config,
        }
        _ws_send_frame(sock, 0x1, json.dumps(start_message, ensure_ascii=False).encode("utf-8"))

        ready_deadline = time.monotonic() + 6.0
        received_events: list[dict[str, Any]] = []
        while time.monotonic() < ready_deadline:
            frame = _ws_recv_frame(sock, timeout_s=1.0)
            if frame is None:
                continue
            opcode, payload = frame
            if opcode == 0x1:
                message = json.loads(payload.decode("utf-8", errors="replace"))
                if isinstance(message, dict):
                    received_events.append(message)
                if isinstance(message, dict) and str(message.get("type") or "").lower() == "error":
                    raise RuntimeError(f"asr_start_error:{message.get('message')}")
                if isinstance(message, dict) and str(message.get("type") or "").lower() == "ready":
                    break
            elif opcode == 0x8:
                raise RuntimeError("ws_closed_before_ready")
        else:
            raise RuntimeError("asr_ready_timeout")

        pcm = read_wav_pcm(normalized_wav)
        chunk_ms = int(config.get("chunk_ms") or resolve_sauc_chunk_ms(config.get("seg_duration_ms")))
        tail_padding_ms = compute_tail_padding_ms(
            pcm=pcm,
            min_record_ms=int(config.get("min_record_ms") or DEFAULT_ASR_MIN_RECORD_MS),
            stop_grace_ms=int(config.get("stop_grace_ms") or DEFAULT_ASR_STOP_GRACE_MS),
        )
        asr_start = time.perf_counter()
        send_pcm_realtime(
            sock,
            pcm=pcm,
            chunk_ms=chunk_ms,
            tail_padding_ms=tail_padding_ms,
        )
        _ws_send_frame(sock, 0x1, json.dumps({"type": "stop"}, ensure_ascii=False).encode("utf-8"))

        final_text = ""
        last_partial = ""
        final_elapsed = None
        deadline = time.monotonic() + max(0.2, (int(config.get("final_wait_ms") or DEFAULT_ASR_FINAL_WAIT_MS) / 1000.0))
        while time.monotonic() < deadline:
            frame = _ws_recv_frame(sock, timeout_s=1.0)
            if frame is None:
                continue
            opcode, payload = frame
            if opcode == 0x1:
                message = json.loads(payload.decode("utf-8", errors="replace"))
                if isinstance(message, dict):
                    received_events.append(message)
                msg_type = str(message.get("type") or "").lower() if isinstance(message, dict) else ""
                if msg_type == "error":
                    raise RuntimeError(f"asr_stream_error:{message.get('message')}")
                if msg_type == "partial":
                    last_partial = str(message.get("text") or "")
                if msg_type == "final":
                    final_text = str(message.get("text") or "")
                    final_elapsed = round(time.perf_counter() - asr_start, 4)
                    break
            elif opcode == 0x8:
                break

        if not final_text:
            final_text = resolve_final_timeout_text(
                str(config.get("final_timeout_strategy") or DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY),
                last_partial,
            )
            final_elapsed = round(time.perf_counter() - asr_start, 4)
            received_events.append(
                {
                    "type": "final_timeout",
                    "strategy": str(config.get("final_timeout_strategy") or DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY),
                    "text": final_text,
                    "last_partial": last_partial,
                }
            )
        return {
            "final_text": final_text,
            "last_partial": last_partial,
            "events": received_events,
            "elapsed_s": final_elapsed,
        }
    finally:
        try:
            _ws_send_frame(sock, 0x8, b"")
        except Exception:
            pass
        sock.close()


def run_voicekit_asr_roundtrip(
    *,
    base_url: str,
    request_id: str,
    client_id: str,
    normalized_wav: bytes,
    timing_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ws_url = _base_to_ws(base_url, "/voicekit/ws/asr")
    parsed = urllib.parse.urlparse(ws_url)
    host = parsed.hostname or "127.0.0.1"
    port = int(parsed.port or (443 if parsed.scheme == "wss" else 80))
    path = parsed.path or "/voicekit/ws/asr"

    raw_sock = socket.create_connection((host, port), timeout=10.0)
    if parsed.scheme == "wss":
        ctx = ssl.create_default_context()
        sock: socket.socket = ctx.wrap_socket(raw_sock, server_hostname=host)
    else:
        sock = raw_sock

    try:
        key = _build_ws_key()
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        )
        sock.sendall(request.encode("ascii"))
        status, headers, rest = _read_http_response(sock, timeout_s=10.0)
        if not status.startswith("HTTP/1.1 101"):
            body_snippet = rest[:200].decode("utf-8", errors="replace")
            raise RuntimeError(f"ws_handshake_failed:{status}:{body_snippet}")
        if headers.get("sec-websocket-accept", "") != _expected_accept(key):
            raise RuntimeError("ws_handshake_accept_mismatch")

        start_message = {
            "type": "start",
            "protocol_version": 1,
            "request_id": request_id,
            "client_id": client_id,
            "auth_token": "",
            "sample_rate": TARGET_SAMPLE_RATE,
            "encoding": "pcm_s16le",
            "continuous": False,
            "wake_word_enabled": False,
            "wake_word": "",
            "wake_words": [],
            "wake_match_mode": "contains",
            "wake_cooldown_ms": 0,
            "wake_max_pos": 2,
            "emit_prewake": False,
        }
        _ws_send_frame(sock, 0x1, json.dumps(start_message, ensure_ascii=False).encode("utf-8"))

        received_events: list[dict[str, Any]] = []
        pre_audio_deadline = time.monotonic() + 0.5
        while time.monotonic() < pre_audio_deadline:
            frame = _ws_recv_frame(sock, timeout_s=0.05)
            if frame is None:
                continue
            opcode, payload = frame
            if opcode == 0x1:
                message = json.loads(payload.decode("utf-8", errors="replace"))
                if isinstance(message, dict):
                    received_events.append(message)
                if isinstance(message, dict) and str(message.get("type") or "").lower() == "error":
                    raise RuntimeError(f"voicekit_start_error:{message.get('error') or message.get('message')}")
            elif opcode == 0x8:
                raise RuntimeError("voicekit_closed_before_audio")

        pcm = read_wav_pcm(normalized_wav)
        timing = timing_config or {}
        tail_padding_ms = compute_tail_padding_ms(
            pcm=pcm,
            min_record_ms=int(timing.get("asrMinRecordMs") or DEFAULT_ASR_MIN_RECORD_MS),
            stop_grace_ms=int(timing.get("asrStopGraceMs") or DEFAULT_ASR_STOP_GRACE_MS),
        )
        asr_start = time.perf_counter()
        send_pcm_realtime(
            sock,
            pcm=pcm,
            chunk_ms=VOICEKIT_FRAME_MS,
            tail_padding_ms=tail_padding_ms,
        )
        _ws_send_frame(sock, 0x1, json.dumps({"type": "stop"}, ensure_ascii=False).encode("utf-8"))

        final_text = ""
        last_partial = ""
        final_elapsed = None
        deadline = time.monotonic() + max(
            0.2,
            (int(timing.get("asrFinalWaitMs") or DEFAULT_ASR_FINAL_WAIT_MS) / 1000.0),
        )
        while time.monotonic() < deadline:
            frame = _ws_recv_frame(sock, timeout_s=1.0)
            if frame is None:
                continue
            opcode, payload = frame
            if opcode == 0x1:
                message = json.loads(payload.decode("utf-8", errors="replace"))
                if isinstance(message, dict):
                    received_events.append(message)
                msg_type = str(message.get("type") or "").lower() if isinstance(message, dict) else ""
                if msg_type == "error":
                    raise RuntimeError(f"voicekit_stream_error:{message.get('error') or message.get('message')}")
                if msg_type == "partial":
                    last_partial = str(message.get("text") or "")
                if msg_type == "final":
                    final_text = str(message.get("text") or "")
                    final_elapsed = round(time.perf_counter() - asr_start, 4)
                    break
            elif opcode == 0x8:
                break

        if not final_text:
            final_text = resolve_final_timeout_text(
                str(timing.get("asrFinalTimeoutStrategy") or DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY),
                last_partial,
            )
            final_elapsed = round(time.perf_counter() - asr_start, 4)
            received_events.append(
                {
                    "type": "final_timeout",
                    "strategy": str(timing.get("asrFinalTimeoutStrategy") or DEFAULT_ASR_FINAL_TIMEOUT_STRATEGY),
                    "text": final_text,
                    "last_partial": last_partial,
                }
            )
        return {
            "final_text": final_text,
            "last_partial": last_partial,
            "events": received_events,
            "elapsed_s": final_elapsed,
        }
    finally:
        try:
            _ws_send_frame(sock, 0x8, b"")
        except Exception:
            pass
        sock.close()


def request_tts_audio(
    *,
    base_url: str,
    sentence: str,
    request_id: str,
    client_id: str,
    tts_request_config: dict[str, Any],
) -> tuple[bytes, float]:
    payload = {
        "text": sentence,
        "request_id": request_id,
        "client_id": client_id,
        "tts_provider": str(tts_request_config.get("resolved_provider") or "").strip(),
    }
    voice = str(tts_request_config.get("voice") or "").strip()
    if voice:
        payload["tts_voice"] = voice
    started = time.perf_counter()
    audio_bytes, _ = http_post_json_for_bytes(
        f"{base_url}/api/text_to_speech_stream",
        payload,
        timeout_s=HTTP_TIMEOUT_S,
        headers={"X-Client-ID": client_id, "X-Request-ID": request_id},
    )
    elapsed = round(time.perf_counter() - started, 4)
    if not audio_bytes:
        raise RuntimeError("tts_empty_audio")
    return audio_bytes, elapsed


def run_single_case(
    *,
    index: int,
    sentence: str,
    run_dir: Path,
    base_url: str,
    tts_request_config: dict[str, Any],
    asr_provider: str,
    sauc_config: dict[str, Any],
    asr_runtime_settings: dict[str, Any],
    patch_wav_header_sizes,
    normalize_question,
) -> CaseResult:
    request_id = f"roundtrip_{index:02d}_{int(time.time() * 1000)}"
    result = CaseResult(
        index=index,
        sentence=sentence,
        normalized_source_text=normalize_question(sentence),
        request_id=request_id,
        tts_requested_provider=str(tts_request_config.get("resolved_provider") or "").strip(),
        tts_requested_voice=str(tts_request_config.get("voice") or "").strip(),
        tts_log_notes=[],
        diff_tags=[],
        asr_events=[],
    )
    case_prefix = f"{index:02d}"

    try:
        raw_audio, tts_elapsed = request_tts_audio(
            base_url=base_url,
            sentence=sentence,
            request_id=request_id,
            client_id=CLIENT_ID,
            tts_request_config=tts_request_config,
        )
        result.tts_elapsed_s = tts_elapsed

        raw_audio_path = run_dir / f"{case_prefix}_tts_raw.wav"
        raw_audio_path.write_bytes(raw_audio)
        result.raw_tts_wav_path = str(raw_audio_path)

        fixed_wav, raw_spec, normalized_wav, normalized_spec = normalize_wav_for_asr(
            raw_audio,
            patch_wav_header_sizes,
        )
        if fixed_wav != raw_audio:
            raw_audio_path.write_bytes(fixed_wav)

        normalized_path = run_dir / f"{case_prefix}_asr_input_16k.wav"
        normalized_path.write_bytes(normalized_wav)
        result.normalized_wav_path = str(normalized_path)
        result.tts_raw_audio_spec = raw_spec
        result.normalized_audio_spec = normalized_spec

        if asr_provider == "sauc_ws":
            asr_payload = run_sauc_asr_roundtrip(
                base_url=base_url,
                request_id=request_id,
                client_id=CLIENT_ID,
                config=sauc_config,
                normalized_wav=normalized_wav,
            )
        elif asr_provider == "voicekit_ws":
            asr_payload = run_voicekit_asr_roundtrip(
                base_url=base_url,
                request_id=request_id,
                client_id=CLIENT_ID,
                normalized_wav=normalized_wav,
                timing_config=asr_runtime_settings,
            )
        else:
            raise RuntimeError(f"unsupported_asr_provider:{asr_provider}")
        asr_text = str(asr_payload.get("final_text") or "")
        result.asr_raw_text = asr_text
        result.asr_normalized_text = normalize_question(asr_text)
        result.asr_events = [evt for evt in asr_payload.get("events", []) if isinstance(evt, dict)]
        result.asr_final_elapsed_s = asr_payload.get("elapsed_s")

        result.raw_exact_match = sentence == result.asr_raw_text
        result.normalized_exact_match = result.normalized_source_text == result.asr_normalized_text
        metrics = levenshtein_metrics(result.normalized_source_text, result.asr_normalized_text)
        result.levenshtein_distance = int(metrics["distance"])
        result.levenshtein_char_accuracy = float(metrics["accuracy"])
        result.diff_tags = compute_diff_tags(sentence, result.asr_raw_text, metrics)
        result.status = "ok"
        return result
    except Exception as exc:
        result.error = str(exc)
        if result.asr_normalized_text == "" and result.asr_raw_text:
            result.asr_normalized_text = normalize_question(result.asr_raw_text)
        metrics = levenshtein_metrics(result.normalized_source_text, result.asr_normalized_text)
        result.levenshtein_distance = int(metrics["distance"])
        result.levenshtein_char_accuracy = float(metrics["accuracy"])
        result.diff_tags = compute_diff_tags(sentence, result.asr_raw_text, metrics)
        result.status = "failed"
        return result


def compute_summary(cases: list[CaseResult]) -> dict[str, Any]:
    total = len(cases)
    success_cases = [case for case in cases if case.status == "ok"]
    failed_cases = [case for case in cases if case.status != "ok"]
    tag_counter: Counter[str] = Counter()
    accuracies: list[float] = []
    for case in cases:
        tag_counter.update(case.diff_tags or [])
        if case.levenshtein_char_accuracy is not None:
            accuracies.append(float(case.levenshtein_char_accuracy))

    return {
        "total_cases": total,
        "ok_cases": len(success_cases),
        "failed_cases": len(failed_cases),
        "raw_exact_matches": sum(1 for case in cases if case.raw_exact_match),
        "normalized_exact_matches": sum(1 for case in cases if case.normalized_exact_match),
        "average_char_accuracy": round(sum(accuracies) / len(accuracies), 4) if accuracies else None,
        "difference_tag_counts": dict(sorted(tag_counter.items())),
    }


def dedupe_keep_order(items: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in items:
        text = str(item or "").strip()
        if not text or text in seen:
            continue
        out.append(text)
        seen.add(text)
    return out


def analyze_tts_log_for_cases(log_path: Path, cases: list[CaseResult]) -> dict[str, Any]:
    if not log_path.exists():
        return {
            "backend_log_present": False,
            "observed_provider_counts": {},
            "observed_fallback_counts": {},
            "issue_counts": {},
        }

    lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
    observed_provider_counts: Counter[str] = Counter()
    observed_fallback_counts: Counter[str] = Counter()
    issue_counts: Counter[str] = Counter()

    for case in cases:
        if not case.request_id:
            continue
        request_lines = [line for line in lines if f"[{case.request_id}]" in line]
        notes: list[str] = []
        selected_provider = ""
        actual_provider = ""
        fallback_provider = ""

        for line in request_lines:
            selected_match = re.search(r"tts_provider_select provider=([^\s]+)", line)
            if selected_match:
                selected_provider = selected_match.group(1)
            fallback_match = re.search(r"fallback_to=([a-z0-9_]+)", line.lower())
            if fallback_match:
                fallback_provider = fallback_match.group(1)
            if "modelscope_unavailable_fallback" in line:
                notes.append("modelscope_unavailable")
            if "edge_fallback_failed" in line:
                notes.append("edge_fallback_failed")
            if "tts_stream_exception" in line:
                notes.append("tts_stream_exception")
            if "dashscope_tts_call" in line or "bailian_http_tts_request" in line:
                actual_provider = "bailian"
            elif "edge_tts_request" in line:
                actual_provider = "edge"
            elif "sapi_tts_request" in line:
                actual_provider = "sapi"

        if not actual_provider:
            if fallback_provider:
                actual_provider = fallback_provider
            elif selected_provider:
                actual_provider = selected_provider
            elif case.tts_requested_provider:
                actual_provider = case.tts_requested_provider

        case.tts_observed_provider = actual_provider
        case.tts_observed_fallback_provider = fallback_provider
        case.tts_log_notes = dedupe_keep_order(notes)

        if actual_provider:
            observed_provider_counts[actual_provider] += 1
        if fallback_provider:
            observed_fallback_counts[fallback_provider] += 1
        issue_counts.update(case.tts_log_notes or [])

    return {
        "backend_log_present": True,
        "observed_provider_counts": dict(sorted(observed_provider_counts.items())),
        "observed_fallback_counts": dict(sorted(observed_fallback_counts.items())),
        "issue_counts": dict(sorted(issue_counts.items())),
    }


def md_escape(text: Any) -> str:
    return str(text or "").replace("|", "\\|").replace("\n", "<br>")


def build_report(
    *,
    run_id: str,
    run_dir: Path,
    base_url: str | None,
    tts_provider: str,
    tts_request_config: dict[str, Any] | None,
    tts_log_summary: dict[str, Any] | None,
    asr_provider: str,
    dependency_actions: list[str],
    settings_summary: dict[str, Any] | None,
    health_summary: dict[str, Any] | None,
    cases: list[CaseResult],
    summary: dict[str, Any] | None,
    blocked_reason: str | None,
) -> str:
    lines: list[str] = []
    lines.append("# TTS→ASR 十句回环测试报告")
    lines.append("")
    lines.append(f"- 运行时间: `{run_id}`")
    lines.append(f"- 产物目录: `{run_dir}`")
    lines.append(f"- 主仓库: `{RAGINT_ROOT}`")
    lines.append(f"- 链路: `TTS={tts_provider}` -> `ASR={asr_provider}`")
    if base_url:
        lines.append(f"- 本次后端地址: `{base_url}`")
    lines.append("")

    lines.append("## 环境与预检结果")
    lines.append("")
    lines.append(f"- Python: `{sys.version.split()[0]}`")
    lines.append(f"- 依赖补齐动作: `{', '.join(dependency_actions) if dependency_actions else 'none'}`")
    if tts_request_config:
        lines.append(f"- 请求的 TTS provider: `{tts_request_config.get('requested_provider')}`")
        lines.append(f"- 实际发送的 TTS provider: `{tts_request_config.get('resolved_provider')}`")
        lines.append(f"- 实际发送的 TTS voice: `{tts_request_config.get('voice')}`")
        lines.append(f"- TTS speed(仅前端播放倍率): `{tts_request_config.get('playback_speed')}`")
        lines.append(f"- TTS fetch concurrency(前端预取): `{tts_request_config.get('fetch_concurrency')}`")
    if settings_summary and "asrProviderType" in settings_summary:
        lines.append(f"- app_settings.ttsMode: `{settings_summary.get('ttsMode')}`")
        lines.append(f"- app_settings.modelscopeVoice: `{settings_summary.get('modelscopeVoice')}`")
        lines.append(f"- app_settings.ttsSpeed: `{settings_summary.get('ttsSpeed')}`")
        lines.append(f"- app_settings.ttsFetchConcurrency: `{settings_summary.get('ttsFetchConcurrency')}`")
        lines.append(f"- app_settings.asrProviderType: `{settings_summary.get('asrProviderType')}`")
        lines.append(f"- asrMinRecordMs: `{settings_summary.get('asrMinRecordMs')}`")
        lines.append(f"- asrStopGraceMs: `{settings_summary.get('asrStopGraceMs')}`")
        lines.append(f"- asrFinalWaitMs: `{settings_summary.get('asrFinalWaitMs')}`")
        lines.append(f"- asrFinalTimeoutStrategy: `{settings_summary.get('asrFinalTimeoutStrategy')}`")
        lines.append(f"- saucWsUrl: `{settings_summary.get('saucWsUrl')}`")
        lines.append(f"- saucResourceId: `{settings_summary.get('saucResourceId')}`")
        lines.append(f"- saucAppKey 已配置: `{settings_summary.get('saucAppKey_present')}`")
        lines.append(f"- saucAccessKey 已配置: `{settings_summary.get('saucAccessKey_present')}`")
        lines.append(f"- saucModelName: `{settings_summary.get('saucModelName')}`")
        lines.append(f"- saucSegmentDurationMs: `{settings_summary.get('saucSegmentDurationMs')}`")
        lines.append(f"- saucChunkMs(frontend real-time): `{settings_summary.get('saucChunkMs')}`")
        lines.append(f"- saucEnableNonstream: `{settings_summary.get('saucEnableNonstream')}`")
        lines.append(f"- tts.bailian.api_key 已配置: `{settings_summary.get('ttsBailianApiKeyPresent')}`")
        lines.append(f"- tts.bailian.voice: `{settings_summary.get('ttsBailianVoice')}`")
        lines.append(f"- tts.bailian.model: `{settings_summary.get('ttsBailianModel')}`")
        lines.append(f"- tts.bailian.speech_rate: `{settings_summary.get('ttsBailianSpeechRate')}`")
        lines.append(f"- edge_tts 可用: `{settings_summary.get('edgeTtsAvailable')}`")
        lines.append(f"- dashscope SDK 可用(TTS): `{settings_summary.get('dashscopeSdkAvailable')}`")
    if settings_summary and "dashscope_api_key_present" in settings_summary:
        lines.append(f"- voicekit 路径: `{settings_summary.get('voicekit_route')}`")
        lines.append(f"- dashscope_api_key 已配置: `{settings_summary.get('dashscope_api_key_present')}`")
        lines.append(f"- dashscope_model: `{settings_summary.get('dashscope_model')}`")
        lines.append(f"- dashscope_ws_url: `{settings_summary.get('dashscope_ws_url')}`")
        lines.append(f"- tts_bailian_api_key 已配置: `{settings_summary.get('tts_bailian_api_key_present')}`")
    if health_summary and "registered" in health_summary:
        lines.append(f"- SAUC WS registered: `{health_summary.get('registered')}`")
        lines.append(f"- flask_debug: `{health_summary.get('flask_debug')}`")
        lines.append(f"- flask_sock_available: `{health_summary.get('flask_sock_available')}`")
        lines.append(f"- aiohttp_available: `{health_summary.get('aiohttp_available')}`")
        lines.append(f"- simple_websocket_available: `{health_summary.get('simple_websocket_available')}`")
        lines.append(f"- receive_timeout_supported: `{health_summary.get('receive_timeout_supported')}`")
        lines.append(f"- simple_websocket_version: `{health_summary.get('simple_websocket_version')}`")
        lines.append(f"- flask_sock_version: `{health_summary.get('flask_sock_version')}`")
    if tts_log_summary:
        lines.append(f"- backend.log 存在: `{tts_log_summary.get('backend_log_present')}`")
        lines.append(
            f"- 观测到的实际 TTS provider 分布: `{json.dumps(tts_log_summary.get('observed_provider_counts') or {}, ensure_ascii=False)}`"
        )
        lines.append(
            f"- 观测到的 fallback provider 分布: `{json.dumps(tts_log_summary.get('observed_fallback_counts') or {}, ensure_ascii=False)}`"
        )
        lines.append(
            f"- TTS 异常/退化事件分布: `{json.dumps(tts_log_summary.get('issue_counts') or {}, ensure_ascii=False)}`"
        )
    if health_summary and "asr_voicekit_available" in health_summary:
        lines.append(f"- asr_voicekit 可用: `{health_summary.get('asr_voicekit_available')}`")
        lines.append(f"- dashscope SDK 可用: `{health_summary.get('dashscope_available')}`")
    if blocked_reason:
        lines.append(f"- 结论: `BLOCKED`")
        lines.append(f"- 原因: `{blocked_reason}`")
    else:
        lines.append("- 结论: `PASS`")
    lines.append("")

    if blocked_reason:
        return "\n".join(lines) + "\n"

    lines.append("## 10 句逐条对比表")
    lines.append("")
    lines.append("| # | 原句 | normalize_question 后文本 | TTS 原始音频规格 | 标准化后音频规格 | ASR 原文 | ASR 归一化文本 | 原文精确匹配 | 归一化精确匹配 | Levenshtein 字符准确率 | 差异标签 | TTS 耗时(s) | ASR 最终返回耗时(s) | 状态 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for case in cases:
        lines.append(
            "| {idx} | {src} | {norm_src} | {raw_spec} | {norm_spec} | {asr_raw} | {asr_norm} | {raw_match} | {norm_match} | {acc} | {tags} | {tts_t} | {asr_t} | {status} |".format(
                idx=case.index,
                src=md_escape(case.sentence),
                norm_src=md_escape(case.normalized_source_text),
                raw_spec=md_escape(format_audio_spec(case.tts_raw_audio_spec)),
                norm_spec=md_escape(format_audio_spec(case.normalized_audio_spec)),
                asr_raw=md_escape(case.asr_raw_text),
                asr_norm=md_escape(case.asr_normalized_text),
                raw_match=case.raw_exact_match,
                norm_match=case.normalized_exact_match,
                acc=case.levenshtein_char_accuracy,
                tags=md_escape(",".join(case.diff_tags or [])),
                tts_t=case.tts_elapsed_s,
                asr_t=case.asr_final_elapsed_s,
                status=md_escape(case.status if not case.error else f"{case.status}:{case.error}"),
            )
        )
    lines.append("")

    lines.append("## 总体统计")
    lines.append("")
    lines.append(f"- 总样本数: `{summary.get('total_cases')}`")
    lines.append(f"- 成功样本数: `{summary.get('ok_cases')}`")
    lines.append(f"- 失败样本数: `{summary.get('failed_cases')}`")
    lines.append(f"- 原文精确匹配数: `{summary.get('raw_exact_matches')}`")
    lines.append(f"- 归一化精确匹配数: `{summary.get('normalized_exact_matches')}`")
    lines.append(f"- 平均字符准确率: `{summary.get('average_char_accuracy')}`")
    lines.append("")

    lines.append("## 问题类型分布")
    lines.append("")
    tag_counts = summary.get("difference_tag_counts") or {}
    if tag_counts:
        for tag, count in tag_counts.items():
            lines.append(f"- `{tag}`: `{count}`")
    else:
        lines.append("- 无差异标签。")
    lines.append("")

    lines.append("## 最差 3 条样本分析")
    lines.append("")
    worst_cases = sorted(
        cases,
        key=lambda case: (
            9999 if case.levenshtein_char_accuracy is None else case.levenshtein_char_accuracy,
            case.index,
        ),
    )[:3]
    for case in worst_cases:
        lines.append(
            f"- Case {case.index}: 准确率 `{case.levenshtein_char_accuracy}`，标签 `{','.join(case.diff_tags or []) or 'none'}`，"
            f" 原句 `{case.sentence}`，ASR `{case.asr_raw_text or '<empty>'}`。"
        )
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    args = parse_args()
    requested_tts_provider = str(args.tts_provider or DEFAULT_TTS_PROVIDER).strip().lower() or DEFAULT_TTS_PROVIDER
    requested_asr_provider = str(args.asr_provider or DEFAULT_ASR_PROVIDER).strip().lower() or DEFAULT_ASR_PROVIDER
    tts_request_config: dict[str, Any] = {
        "requested_provider": requested_tts_provider,
        "resolved_provider": "",
        "voice": "",
        "playback_speed": 1.0,
        "fetch_concurrency": 4,
        "send_tts_speed": False,
        "report_label": requested_tts_provider,
    }
    asr_provider = requested_asr_provider
    run_id = now_run_id()
    run_dir = ARTIFACTS_ROOT / run_id
    run_dir.mkdir(parents=True, exist_ok=True)

    dependency_actions: list[str] = []
    settings_summary: dict[str, Any] | None = None
    health_summary: dict[str, Any] | None = None
    tts_log_summary: dict[str, Any] | None = None
    base_url: str | None = None
    cases: list[CaseResult] = []
    summary: dict[str, Any] | None = None
    blocked_reason: str | None = None

    backend_proc: subprocess.Popen[bytes] | None = None
    backend_log = None

    try:
        if not RAGINT_ROOT.exists():
            raise BlockedRunError(f"ragint_repo_missing:{RAGINT_ROOT}")

        patch_wav_header_sizes, normalize_question = load_backend_helpers()
        local_settings = load_local_app_settings_snapshot()
        tts_request_config = resolve_requested_tts_config(requested_tts_provider, local_settings)
        asr_provider = resolve_requested_asr_provider(requested_asr_provider, local_settings)
        dependency_actions = ensure_runtime_dependencies(asr_provider=asr_provider)

        sauc_config: dict[str, Any] = {}
        if asr_provider == "voicekit_ws":
            settings_summary = load_voicekit_runtime_summary()
            health_summary = {
                "asr_voicekit_available": bool(settings_summary.get("asr_voicekit_available")),
                "dashscope_available": bool(settings_summary.get("dashscope_available")),
            }
            validate_voicekit_runtime(settings_summary)

        port = find_free_port()
        print_step(f"Starting RagInt backend on port {port}")
        backend_proc, backend_log, base_url = start_backend(run_dir, port=port, asr_provider=asr_provider)

        app_settings_payload = http_get_json(f"{base_url}/api/app_settings")
        settings = parse_app_settings(app_settings_payload)
        runtime_tts_provider = normalize_tts_provider_type(settings.get("ttsMode"), default="")
        if requested_tts_provider == CURRENT_TTS_PROVIDER and runtime_tts_provider != tts_request_config.get("resolved_provider"):
            raise BlockedRunError(
                "current_tts_provider_changed_during_startup:"
                f"prestart={tts_request_config.get('resolved_provider') or '<empty>'},runtime={runtime_tts_provider or '<empty>'}"
            )
        runtime_provider = normalize_asr_provider_type(settings.get("asrProviderType"))
        if requested_asr_provider == CURRENT_ASR_PROVIDER and runtime_provider != asr_provider:
            raise BlockedRunError(
                f"current_asr_provider_changed_during_startup:prestart={asr_provider or '<empty>'},runtime={runtime_provider or '<empty>'}"
            )

        if asr_provider == "sauc_ws":
            settings_summary = validate_settings(settings, expected_provider="sauc_ws")

            health_payload = http_get_json(f"{base_url}/api/asr/sauc/health")
            health_summary = validate_health(health_payload)

            sauc_config = build_sauc_start_config(settings)
        elif asr_provider == "voicekit_ws":
            if runtime_provider != "voicekit_ws":
                raise BlockedRunError(f"asr_provider_mismatch:expected=voicekit_ws,actual={runtime_provider or '<empty>'}")
            runtime_settings_summary = summarize_settings(settings)
            merged_summary = dict(runtime_settings_summary)
            merged_summary.update(settings_summary or {})
            settings_summary = merged_summary
        else:
            raise BlockedRunError(f"unsupported_asr_provider:{asr_provider}")

        merged_runtime_summary = dict(settings_summary or {})
        merged_runtime_summary.update(load_tts_runtime_summary())
        settings_summary = merged_runtime_summary

        for index, sentence in enumerate(SENTENCES, start=1):
            print_step(f"Running case {index}/10")
            case = run_single_case(
                index=index,
                sentence=sentence,
                run_dir=run_dir,
                base_url=base_url,
                tts_request_config=tts_request_config,
                asr_provider=asr_provider,
                sauc_config=sauc_config,
                asr_runtime_settings=settings_summary or {},
                patch_wav_header_sizes=patch_wav_header_sizes,
                normalize_question=normalize_question,
            )
            cases.append(case)
        summary = compute_summary(cases)
    except BlockedRunError as exc:
        blocked_reason = str(exc)
        print_step(f"Blocked: {blocked_reason}")
    finally:
        stop_backend(backend_proc, backend_log)

    tts_log_summary = analyze_tts_log_for_cases(run_dir / "backend.log", cases)

    result_payload = {
        "run_id": run_id,
        "status": "blocked" if blocked_reason else "completed",
        "chain": {
            "requested_tts_provider": requested_tts_provider,
            "tts_provider": tts_request_config.get("resolved_provider"),
            "tts_voice": tts_request_config.get("voice"),
            "tts_playback_speed": tts_request_config.get("playback_speed"),
            "tts_send_speed": bool(tts_request_config.get("send_tts_speed")),
            "requested_asr_provider": requested_asr_provider,
            "asr_provider": asr_provider,
        },
        "base_url": base_url,
        "artifacts_dir": str(run_dir),
        "dependency_actions": dependency_actions,
        "settings_summary": settings_summary,
        "health_summary": health_summary,
        "tts_log_summary": tts_log_summary,
        "blocked_reason": blocked_reason,
        "cases": [asdict(case) for case in cases],
        "summary": summary,
    }
    write_json(run_dir / "results.json", result_payload)
    report_text = build_report(
        run_id=run_id,
        run_dir=run_dir,
        base_url=base_url,
        tts_provider=str(tts_request_config.get("report_label") or tts_request_config.get("resolved_provider") or requested_tts_provider),
        tts_request_config=tts_request_config,
        tts_log_summary=tts_log_summary,
        asr_provider=asr_provider,
        dependency_actions=dependency_actions,
        settings_summary=settings_summary,
        health_summary=health_summary,
        cases=cases,
        summary=summary,
        blocked_reason=blocked_reason,
    )
    write_text(run_dir / "report.md", report_text)
    print_step(f"Artifacts written to {run_dir}")
    return 2 if blocked_reason else 0


if __name__ == "__main__":
    raise SystemExit(main())
