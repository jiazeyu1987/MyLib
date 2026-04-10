#!/usr/bin/env python3
from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import logging
import os
import queue
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from typing import Any

from flask import Flask, Response, jsonify, request


ALLOWED_TTS_PROVIDERS = {"modelscope", "bailian", "dashscope", "flash", "edge", "sapi"}


def _read_env_str(name: str, default: str = "") -> str:
    return str(os.environ.get(name) or default).strip()


def _read_env_int(name: str, default: int) -> int:
    raw = _read_env_str(name, str(default))
    try:
        return int(raw)
    except Exception:
        return int(default)


def _read_env_float(name: str, default: float) -> float:
    raw = _read_env_str(name, str(default))
    try:
        return float(raw)
    except Exception:
        return float(default)


def _read_env_bool(name: str, default: bool) -> bool:
    raw = _read_env_str(name, "1" if default else "0").lower()
    return raw in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class TtsRuntimeConfig:
    api_key: str
    voice: str
    model: str
    speech_rate: float
    audio_format: str
    sample_rate: int
    timeout_s: float
    default_provider: str
    response_mimetype: str
    enable_edge_fallback: bool
    enable_sapi_fallback: bool
    edge_voice: str
    edge_rate: str
    edge_volume: str
    edge_output_format: str
    edge_timeout_s: float
    sapi_voice: str
    sapi_rate: int
    sapi_volume: int
    sapi_timeout_s: float

    @staticmethod
    def from_env() -> "TtsRuntimeConfig":
        api_key = _read_env_str("BAILIAN_API_KEY")
        if not api_key:
            raise RuntimeError("missing env BAILIAN_API_KEY")

        provider = _read_env_str("TTS_PROVIDER", "modelscope").lower() or "modelscope"
        if provider not in ALLOWED_TTS_PROVIDERS:
            raise RuntimeError(
                f"invalid TTS_PROVIDER={provider!r}; allowed={sorted(ALLOWED_TTS_PROVIDERS)}"
            )

        voice = _read_env_str("BAILIAN_TTS_VOICE", "longxiaochun")
        if not voice:
            raise RuntimeError("missing env BAILIAN_TTS_VOICE")

        model = _read_env_str("BAILIAN_TTS_MODEL", "cosyvoice-v1")
        if not model:
            raise RuntimeError("missing env BAILIAN_TTS_MODEL")

        speech_rate = max(0.5, min(_read_env_float("BAILIAN_TTS_SPEECH_RATE", 1.0), 2.0))
        audio_format = _read_env_str("BAILIAN_TTS_FORMAT", "wav").lower() or "wav"
        if audio_format not in {"wav", "pcm", "mp3"}:
            raise RuntimeError("BAILIAN_TTS_FORMAT must be one of wav/pcm/mp3")

        sample_rate = _read_env_int("BAILIAN_TTS_SAMPLE_RATE", 16000)
        timeout_s = max(3.0, min(_read_env_float("BAILIAN_TTS_TIMEOUT_S", 25.0), 120.0))
        response_mimetype = _read_env_str("TTS_RESPONSE_MIMETYPE", "audio/wav") or "audio/wav"

        return TtsRuntimeConfig(
            api_key=api_key,
            voice=voice,
            model=model,
            speech_rate=speech_rate,
            audio_format=audio_format,
            sample_rate=sample_rate,
            timeout_s=timeout_s,
            default_provider=provider,
            response_mimetype=response_mimetype,
            # Match 172.30.30.58 route by default: modelscope -> edge -> sapi.
            enable_edge_fallback=_read_env_bool("TTS_ENABLE_EDGE_FALLBACK", True),
            enable_sapi_fallback=_read_env_bool("TTS_ENABLE_SAPI_FALLBACK", True),
            edge_voice=_read_env_str("EDGE_TTS_VOICE", "zh-CN-XiaoxiaoNeural"),
            edge_rate=_read_env_str("EDGE_TTS_RATE", "+0%"),
            edge_volume=_read_env_str("EDGE_TTS_VOLUME", "+0%"),
            edge_output_format=_read_env_str("EDGE_TTS_OUTPUT_FORMAT", "riff-16khz-16bit-mono-pcm"),
            edge_timeout_s=max(3.0, min(_read_env_float("EDGE_TTS_TIMEOUT_S", 25.0), 120.0)),
            sapi_voice=_read_env_str("SAPI_TTS_VOICE", ""),
            sapi_rate=max(-10, min(_read_env_int("SAPI_TTS_RATE", 0), 10)),
            sapi_volume=max(0, min(_read_env_int("SAPI_TTS_VOLUME", 100), 100)),
            sapi_timeout_s=max(3.0, min(_read_env_float("SAPI_TTS_TIMEOUT_S", 30.0), 120.0)),
        )


def _format_to_mimetype(fmt: str) -> str:
    f = str(fmt or "").lower()
    if f == "wav":
        return "audio/wav"
    if f == "mp3":
        return "audio/mpeg"
    if f == "pcm":
        return "application/octet-stream"
    return "application/octet-stream"


def _guess_audio_mimetype(audio: bytes, fallback_fmt: str) -> str:
    if len(audio) >= 12 and audio.startswith(b"RIFF") and audio[8:12] == b"WAVE":
        return "audio/wav"
    if len(audio) >= 3 and audio[:3] == b"ID3":
        return "audio/mpeg"
    if len(audio) >= 2 and audio[0] == 0xFF and (audio[1] & 0xE0) == 0xE0:
        return "audio/mpeg"
    return _format_to_mimetype(fallback_fmt)


def _pick_dashscope_audio_format(*, fmt: str, sample_rate: int):
    from dashscope.audio.tts_v2 import AudioFormat

    sr = int(sample_rate or 16000)
    if fmt == "wav":
        name = f"WAV_{sr}HZ_MONO_16BIT"
        return getattr(AudioFormat, name, None) or getattr(AudioFormat, "WAV_16000HZ_MONO_16BIT", None)
    if fmt == "pcm":
        name = f"PCM_{sr}HZ_MONO_16BIT"
        return getattr(AudioFormat, name, None) or getattr(AudioFormat, "PCM_16000HZ_MONO_16BIT", None)
    if fmt == "mp3":
        name = f"MP3_{sr}HZ_MONO_256KBPS"
        return getattr(AudioFormat, name, None) or getattr(AudioFormat, "MP3_24000HZ_MONO_256KBPS", None)
    return None


class _DashscopeCallback:
    def __init__(self, *, audio_queue: "queue.Queue[bytes | None]", request_id: str, logger: logging.Logger):
        from dashscope.audio.tts_v2 import ResultCallback

        class _Impl(ResultCallback):
            def __init__(self, outer: "_DashscopeCallback"):
                super().__init__()
                self._outer = outer

            def on_open(self):
                self._outer._logger.info("[%s] dashscope_tts_open", self._outer._request_id)

            def on_data(self, data: bytes) -> None:
                if data:
                    self._outer._audio_queue.put(data)

            def on_complete(self):
                self._outer._logger.info("[%s] dashscope_tts_complete", self._outer._request_id)
                self._outer._audio_queue.put(None)

            def on_error(self, message: str):
                self._outer._error = str(message or "").strip() or "dashscope_tts_error"
                self._outer._logger.error("[%s] dashscope_tts_error %s", self._outer._request_id, self._outer._error)
                self._outer._audio_queue.put(None)

            def on_close(self):
                self._outer._logger.info("[%s] dashscope_tts_close", self._outer._request_id)

            def on_event(self, message):
                return

        self._audio_queue = audio_queue
        self._request_id = request_id
        self._logger = logger
        self._error: str | None = None
        self.impl = _Impl(self)

    @property
    def error(self) -> str | None:
        return self._error


def _safe_float(value: Any, default: float) -> float:
    try:
        return float(value)
    except Exception:
        return float(default)


def _synthesize_dashscope_bytes(
    *,
    text: str,
    request_id: str,
    cfg: TtsRuntimeConfig,
    logger: logging.Logger,
    voice: str,
    model: str,
    speech_rate: float,
) -> tuple[bytes, str]:
    import dashscope
    from dashscope.audio.tts_v2 import SpeechSynthesizer

    if not voice:
        raise RuntimeError("dashscope voice is empty")
    if not model:
        raise RuntimeError("dashscope model is empty")

    audio_format = _pick_dashscope_audio_format(fmt=cfg.audio_format, sample_rate=cfg.sample_rate)
    if audio_format is None:
        raise RuntimeError("dashscope audio format not available")

    dashscope.api_key = cfg.api_key
    q: "queue.Queue[bytes | None]" = queue.Queue()
    cb = _DashscopeCallback(audio_queue=q, request_id=request_id, logger=logger)
    synthesizer = SpeechSynthesizer(
        model=model,
        voice=voice,
        format=audio_format,
        speech_rate=speech_rate,
        callback=cb.impl,
    )
    try:
        logger.info(
            "[%s] dashscope_tts_call start chars=%s model=%s voice=%s format=%s sample_rate=%s speech_rate=%.2f",
            request_id,
            len(text),
            model,
            voice,
            cfg.audio_format,
            cfg.sample_rate,
            speech_rate,
        )
        synthesizer.call(text)
        chunks: list[bytes] = []
        deadline = time.perf_counter() + cfg.timeout_s
        while True:
            wait_s = max(0.05, min(1.0, deadline - time.perf_counter()))
            if wait_s <= 0:
                raise RuntimeError(f"dashscope_tts_timeout timeout_s={cfg.timeout_s}")
            try:
                item = q.get(timeout=wait_s)
            except queue.Empty:
                if cb.error:
                    break
                continue
            if item is None:
                break
            if item:
                chunks.append(item)
                deadline = time.perf_counter() + cfg.timeout_s

        if cb.error:
            raise RuntimeError(cb.error)
        audio = b"".join(chunks)
        if not audio:
            raise RuntimeError("dashscope_tts_no_audio")
        mimetype = _guess_audio_mimetype(audio, cfg.audio_format)
        return audio, mimetype
    finally:
        with contextlib.suppress(Exception):
            synthesizer.close()


def _is_rate_quota_error(exc: Exception) -> bool:
    text = str(exc or "").strip()
    if not text:
        return False
    return "Throttling.RateQuota" in text or "Requests rate limit exceeded" in text


def _is_bailian_missing_config_error(exc: Exception) -> bool:
    text = str(exc or "").strip().lower()
    if not text:
        return False
    markers = (
        "tts.bailian.api_key is required",
        "tts.bailian.voice is required",
        "tts.bailian.url is required",
        "dashscope sdk not available",
    )
    return any(marker in text for marker in markers)


def _is_bailian_recoverable_error(exc: Exception) -> bool:
    text = str(exc or "").strip().lower()
    if not text:
        return False
    if _is_bailian_missing_config_error(exc):
        return True
    markers = (
        '"error_code":"invalidparameter"',
        "invalid payload data",
        "engine return error code: 418",
        "please ensure input text is valid.",
    )
    return any(marker in text for marker in markers)


def _edge_rate_with_speed(base_rate: str, speed: float) -> str:
    s = str(base_rate or "").strip()
    base_pct = 0.0
    try:
        if s.endswith("%"):
            base_pct = float(s[:-1])
        elif s:
            base_pct = float(s)
    except Exception:
        base_pct = 0.0
    delta_pct = (float(speed) - 1.0) * 100.0
    pct = max(-80.0, min(base_pct + delta_pct, 100.0))
    sign = "+" if pct >= 0 else ""
    return f"{sign}{pct:.0f}%"


def _sapi_rate_with_speed(base_rate: int, speed: float) -> int:
    delta = int(round((float(speed) - 1.0) * 10.0))
    return max(-10, min(int(base_rate) + delta, 10))


def _synthesize_edge_bytes(
    *,
    text: str,
    request_id: str,
    cfg: TtsRuntimeConfig,
    logger: logging.Logger,
    rate_override: str | None = None,
) -> tuple[bytes, str]:
    try:
        import edge_tts
    except Exception as exc:
        raise RuntimeError(f"edge_tts_not_available: {exc}")

    async def _run() -> bytes:
        communicate = edge_tts.Communicate(
            text=text,
            voice=cfg.edge_voice,
            rate=str(rate_override or cfg.edge_rate),
            volume=cfg.edge_volume,
        )
        if cfg.edge_output_format and hasattr(communicate, "options") and isinstance(communicate.options, dict):
            communicate.options["output_format"] = cfg.edge_output_format

        chunks: list[bytes] = []
        async for item in communicate.stream():
            if not isinstance(item, dict):
                continue
            if item.get("type") != "audio":
                continue
            data = item.get("data")
            if isinstance(data, (bytes, bytearray)) and data:
                chunks.append(bytes(data))
        audio = b"".join(chunks)
        if not audio:
            raise RuntimeError("edge_tts_no_audio")
        return audio

    logger.warning(
        "[%s] fallback_to=edge voice=%s output_format=%s",
        request_id,
        cfg.edge_voice,
        cfg.edge_output_format or "<edge-default>",
    )
    audio = asyncio.run(asyncio.wait_for(_run(), timeout=cfg.edge_timeout_s))
    return audio, _guess_audio_mimetype(audio, "mp3")


def _synthesize_sapi_bytes(
    *,
    text: str,
    request_id: str,
    cfg: TtsRuntimeConfig,
    logger: logging.Logger,
    rate_override: int | None = None,
) -> tuple[bytes, str]:
    if os.name != "nt":
        raise RuntimeError("sapi_tts_unsupported_os")

    rate = int(cfg.sapi_rate if rate_override is None else rate_override)
    logger.warning("[%s] fallback_to=sapi voice=%s rate=%s volume=%s", request_id, cfg.sapi_voice, rate, cfg.sapi_volume)
    text_b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")

    ps = r"""
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$textB64 = $env:SAPI_TEXT_B64
if ([string]::IsNullOrWhiteSpace($textB64)) { exit 2 }
try {
  $textBytes = [Convert]::FromBase64String($textB64)
  $text = [System.Text.Encoding]::UTF8.GetString($textBytes)
} catch {
  exit 3
}
if ([string]::IsNullOrWhiteSpace($text)) { exit 2 }
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($env:SAPI_VOICE -and $env:SAPI_VOICE.Trim().Length -gt 0) { $synth.SelectVoice($env:SAPI_VOICE) }
try { $synth.Rate = [int]$env:SAPI_RATE } catch { $synth.Rate = 0 }
try { $synth.Volume = [int]$env:SAPI_VOLUME } catch { $synth.Volume = 100 }
$ms = New-Object System.IO.MemoryStream
$synth.SetOutputToWaveStream($ms)
$synth.Speak($text)
[Console]::OpenStandardOutput().Write($ms.ToArray(), 0, $ms.ToArray().Length)
"""
    env = dict(os.environ)
    env["SAPI_TEXT_B64"] = text_b64
    env["SAPI_VOICE"] = cfg.sapi_voice
    env["SAPI_RATE"] = str(rate)
    env["SAPI_VOLUME"] = str(cfg.sapi_volume)
    process = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
        input=None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=cfg.sapi_timeout_s,
        env=env,
        check=False,
    )
    if process.returncode != 0:
        err = (process.stderr or b"").decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"sapi_tts_failed rc={process.returncode} err={err}")
    audio = process.stdout or b""
    if not audio:
        raise RuntimeError("sapi_tts_no_audio")
    return audio, _guess_audio_mimetype(audio, "wav")


def synthesize_tts_bytes(
    *,
    text: str,
    request_id: str,
    cfg: TtsRuntimeConfig,
    logger: logging.Logger,
    provider: str,
    voice_override: str = "",
    model_override: str = "",
    speed_override: float | None = None,
) -> tuple[bytes, str, str]:
    provider_norm = str(provider or "").strip().lower() or "modelscope"

    speed_effective = None if speed_override is None else max(0.5, min(float(speed_override), 2.0))

    if provider_norm == "edge":
        rate_override = None if speed_effective is None else _edge_rate_with_speed(cfg.edge_rate, speed_effective)
        audio, mimetype = _synthesize_edge_bytes(
            text=text,
            request_id=request_id,
            cfg=cfg,
            logger=logger,
            rate_override=rate_override,
        )
        return audio, mimetype, "edge"

    if provider_norm == "sapi":
        rate_override = None if speed_effective is None else _sapi_rate_with_speed(cfg.sapi_rate, speed_effective)
        audio, mimetype = _synthesize_sapi_bytes(
            text=text,
            request_id=request_id,
            cfg=cfg,
            logger=logger,
            rate_override=rate_override,
        )
        return audio, mimetype, "sapi"

    if provider_norm not in {"modelscope", "bailian", "dashscope", "flash"}:
        raise RuntimeError(f"unsupported_tts_provider:{provider_norm}")

    # Match RagInt's provider alias behavior.
    logger.info("[%s] tts_provider_select provider=modelscope(mapped_to=bailian)", request_id)

    model = str(model_override or cfg.model).strip()
    voice = str(voice_override or cfg.voice).strip()
    if provider_norm == "flash":
        if not model:
            model = "cosyvoice-v3-flash"
        if not voice:
            voice = "longanyang"

    base_speech_rate = float(cfg.speech_rate)
    if speed_effective is not None:
        speech_rate = max(0.5, min(base_speech_rate * float(speed_effective), 2.0))
    else:
        speech_rate = max(0.5, min(base_speech_rate, 2.0))

    try:
        audio, mimetype = _synthesize_dashscope_bytes(
            text=text,
            request_id=request_id,
            cfg=cfg,
            logger=logger,
            voice=voice,
            model=model,
            speech_rate=speech_rate,
        )
        return audio, mimetype, "dashscope"
    except Exception as exc:
        logger.warning("[%s] dashscope_failed err=%s", request_id, exc)
        should_fallback = _is_rate_quota_error(exc) or _is_bailian_recoverable_error(exc)
        if not should_fallback:
            raise

    errors: list[str] = []
    if cfg.enable_edge_fallback:
        try:
            audio, mimetype = _synthesize_edge_bytes(text=text, request_id=request_id, cfg=cfg, logger=logger)
            return audio, mimetype, "edge"
        except Exception as exc:
            errors.append(f"edge:{exc}")
            logger.warning("[%s] edge_failed err=%s", request_id, exc)

    if cfg.enable_sapi_fallback:
        try:
            audio, mimetype = _synthesize_sapi_bytes(text=text, request_id=request_id, cfg=cfg, logger=logger)
            return audio, mimetype, "sapi"
        except Exception as exc:
            errors.append(f"sapi:{exc}")
            logger.warning("[%s] sapi_failed err=%s", request_id, exc)

    if errors:
        raise RuntimeError(" ; ".join(errors))
    raise RuntimeError("tts_fallback_unavailable: edge_and_sapi_disabled_or_failed")


def create_app(cfg: TtsRuntimeConfig) -> Flask:
    app = Flask(__name__)
    logger = logging.getLogger("tts_mvp_remote_style")

    @app.get("/health")
    def health():
        return jsonify(
            {
                "ok": True,
                "provider": cfg.default_provider,
                "voice": cfg.voice,
                "model": cfg.model,
                "format": cfg.audio_format,
                "sample_rate": cfg.sample_rate,
                "speech_rate": cfg.speech_rate,
                "response_mimetype": cfg.response_mimetype,
                "api_key_configured": bool(cfg.api_key),
                "edge_fallback": cfg.enable_edge_fallback,
                "sapi_fallback": cfg.enable_sapi_fallback,
                "route": "modelscope(mapped_to=bailian) -> edge -> sapi",
            }
        )

    @app.route("/api/text_to_speech_stream", methods=["GET", "POST"])
    @app.route("/api/text_to_speech", methods=["GET", "POST"])
    def text_to_speech_stream():
        data = request.args.to_dict(flat=True) if request.method == "GET" else (request.get_json(silent=True) or {})
        text = str(data.get("text") or "").strip()
        if not text:
            return jsonify({"ok": False, "error": "missing text"}), 400

        provider = str(
            data.get("tts_provider")
            or request.headers.get("X-TTS-Provider")
            or cfg.default_provider
            or "modelscope"
        ).strip().lower()
        if provider not in ALLOWED_TTS_PROVIDERS:
            return jsonify(
                {
                    "ok": False,
                    "error": "unsupported tts_provider",
                    "provider": provider,
                    "allowed": sorted(ALLOWED_TTS_PROVIDERS),
                }
            ), 400

        request_id = str(data.get("request_id") or f"mvp-{int(time.time() * 1000)}")
        voice_override = str(data.get("tts_voice") or request.headers.get("X-TTS-Voice") or "").strip()
        model_override = str(data.get("tts_model") or "").strip()
        speed_raw = data.get("tts_speed", request.headers.get("X-TTS-Speed"))
        speed_override = None if speed_raw is None else _safe_float(speed_raw, 1.0)
        if speed_override is not None:
            speed_override = max(0.5, min(speed_override, 2.0))

        try:
            audio, mimetype, provider_used = synthesize_tts_bytes(
                text=text,
                request_id=request_id,
                cfg=cfg,
                logger=logger,
                provider=provider,
                voice_override=voice_override,
                model_override=model_override,
                speed_override=speed_override,
            )
        except Exception as exc:
            logger.exception("[%s] tts_request_failed", request_id)
            return jsonify({"ok": False, "error": str(exc), "request_id": request_id}), 500

        response_mimetype = str(cfg.response_mimetype or "").strip() or mimetype
        return Response(
            audio,
            status=200,
            mimetype=response_mimetype,
            headers={
                "X-Request-ID": request_id,
                "X-TTS-Provider-Used": provider_used,
            },
        )

    return app


def _configure_logging() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )


def main() -> int:
    _configure_logging()
    logger = logging.getLogger("tts_mvp_remote_style")

    parser = argparse.ArgumentParser(
        description=(
            "Minimal TTS MVP (remote style): /api/text_to_speech_stream -> "
            "modelscope(mapped_to=DashScope) first, then Edge/SAPI fallback on recoverable errors."
        )
    )
    parser.add_argument("--host", default=_read_env_str("TTS_MVP_HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=_read_env_int("TTS_MVP_PORT", 8012))
    parser.add_argument("--probe-text", default="")
    parser.add_argument("--probe-text-b64", default="")
    parser.add_argument("--probe-out", default="")
    args = parser.parse_args()

    try:
        cfg = TtsRuntimeConfig.from_env()
    except Exception as exc:
        logger.error("startup blocked: %s", exc)
        return 2

    probe_text = str(args.probe_text or "")
    probe_text_b64 = str(args.probe_text_b64 or "").strip()
    if probe_text_b64:
        try:
            probe_text = base64.b64decode(probe_text_b64).decode("utf-8")
        except Exception as exc:
            logger.error("invalid --probe-text-b64: %s", exc)
            return 2

    if probe_text:
        out_path = str(args.probe_out or "").strip()
        if not out_path:
            logger.error("probe mode requires --probe-out")
            return 2
        try:
            audio, mimetype, provider_used = synthesize_tts_bytes(
                text=probe_text,
                request_id=f"probe-{int(time.time() * 1000)}",
                cfg=cfg,
                logger=logger,
                provider=cfg.default_provider,
            )
            with open(out_path, "wb") as f:
                f.write(audio)
            logger.info(
                "probe written: path=%s bytes=%s provider_used=%s mimetype=%s",
                out_path,
                len(audio),
                provider_used,
                mimetype,
            )
            return 0
        except Exception as exc:
            logger.error("probe failed: %s", exc)
            return 1

    app = create_app(cfg)
    logger.info(
        "starting tts mvp server host=%s port=%s provider=%s model=%s voice=%s format=%s sample_rate=%s speech_rate=%s response_mimetype=%s edge_fallback=%s sapi_fallback=%s",
        args.host,
        args.port,
        cfg.default_provider,
        cfg.model,
        cfg.voice,
        cfg.audio_format,
        cfg.sample_rate,
        cfg.speech_rate,
        cfg.response_mimetype,
        cfg.enable_edge_fallback,
        cfg.enable_sapi_fallback,
    )
    app.run(host=args.host, port=args.port, debug=False, threaded=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
