from __future__ import annotations

import hashlib
import json
import mimetypes
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from flask import current_app
except Exception:  # pragma: no cover
    current_app = None


def _cfg(key: str, default: str = "") -> str:
    value = ""
    try:
        if current_app is not None:
            value = str(current_app.config.get(key) or "").strip()
    except Exception:
        value = ""
    if value:
        return value
    return str(os.getenv(key, default) or "").strip()


def _bool_env(key: str, default: bool = False) -> bool:
    raw = str(os.getenv(key, "1" if default else "0")).strip().lower()
    return raw in {"1", "true", "yes", "on"}


def _safe_filename(name: str) -> str:
    base = str(name or "blob.bin").strip().replace("\\", "/").split("/")[-1]
    base = "".join(ch if ch.isalnum() or ch in {"-", "_", "."} else "_" for ch in base)
    return base[:160] or "blob.bin"


def _guess_content_type(filename: str, default: str = "application/octet-stream") -> str:
    guessed, _ = mimetypes.guess_type(filename or "")
    return guessed or default


def _object_key(source_id: str, filename: str) -> str:
    ts = datetime.now(timezone.utc).strftime("%Y%m%d")
    safe_source = "".join(ch if ch.isalnum() or ch in {"-", "_"} else "_" for ch in str(source_id or "unknown"))
    digest = hashlib.sha1(f"{safe_source}:{filename}:{datetime.now(timezone.utc).isoformat()}".encode("utf-8")).hexdigest()[:10]
    return f"ingest/{ts}/{safe_source}-{digest}-{_safe_filename(filename)}"


def _version_manifest_file(source_id: str) -> Path:
    safe_source = "".join(ch if ch.isalnum() or ch in {"-", "_"} else "_" for ch in str(source_id or "unknown"))
    return Path(__file__).resolve().parents[2] / "data" / "object_store" / "_versions" / f"{safe_source}.jsonl"


def _record_version(*, source_id: str, object_key: str, backend: str, bytes_size: int, url_or_ref: str) -> tuple[str, int]:
    version_id = hashlib.sha1(
        f"{source_id}|{object_key}|{datetime.now(timezone.utc).isoformat()}|{bytes_size}".encode("utf-8")
    ).hexdigest()[:16]
    manifest = _version_manifest_file(source_id)
    manifest.parent.mkdir(parents=True, exist_ok=True)
    entry = {
        "version_id": version_id,
        "object_key": object_key,
        "backend": backend,
        "bytes": int(bytes_size),
        "url_or_ref": url_or_ref,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with manifest.open("a", encoding="utf-8") as fp:
        fp.write(json.dumps(entry, ensure_ascii=False) + "\n")
    lines = manifest.read_text(encoding="utf-8").splitlines()
    return version_id, len([line for line in lines if line.strip()])


def _store_local(*, key: str, content: bytes) -> dict:
    base = Path(__file__).resolve().parents[2] / "data" / "object_store"
    target = base / key
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    return {
        "backend": "local",
        "object_key": key,
        "url_or_ref": f"file://{target.as_posix()}",
        "bytes": len(content),
    }


def _store_s3(
    *,
    endpoint: str,
    bucket: str,
    key: str,
    content: bytes,
    content_type: str,
    metadata: dict[str, str] | None = None,
) -> dict:
    try:
        import boto3  # type: ignore
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(f"boto3 not installed: {exc}") from exc

    access_key = _cfg("OBJECT_STORE_ACCESS_KEY")
    secret_key = _cfg("OBJECT_STORE_SECRET_KEY")
    region = _cfg("OBJECT_STORE_REGION", "us-east-1")
    verify_ssl = _bool_env("OBJECT_STORE_VERIFY_SSL", default=False)
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key or None,
        aws_secret_access_key=secret_key or None,
        region_name=region or None,
        verify=verify_ssl,
    )
    try:
        client.head_bucket(Bucket=bucket)
    except Exception:
        client.create_bucket(Bucket=bucket)

    kwargs: dict[str, Any] = {
        "Bucket": bucket,
        "Key": key,
        "Body": content,
        "ContentType": content_type,
    }
    if metadata:
        kwargs["Metadata"] = {str(k): str(v) for k, v in metadata.items() if str(k).strip()}
    put_resp = client.put_object(**kwargs) or {}
    version_id = str(put_resp.get("VersionId") or "").strip() or None
    url_ref = f"s3://{bucket}/{key}"
    if version_id:
        url_ref = f"{url_ref}?version_id={version_id}"
    return {
        "backend": "s3",
        "object_key": key,
        "url_or_ref": url_ref,
        "bytes": len(content),
        "version_id": version_id,
    }


def store_ingest_blob(
    *,
    source_id: str,
    filename: str,
    content: bytes,
    content_type: str | None = None,
    metadata: dict[str, str] | None = None,
) -> dict:
    safe_name = _safe_filename(filename)
    key = _object_key(source_id=source_id, filename=safe_name)
    endpoint = _cfg("OBJECT_STORE_ENDPOINT")
    bucket = _cfg("OBJECT_STORE_BUCKET", "rnd-artifacts") or "rnd-artifacts"
    resolved_content_type = content_type or _guess_content_type(safe_name)
    if endpoint:
        try:
            stored = _store_s3(
                endpoint=endpoint,
                bucket=bucket,
                key=key,
                content=content,
                content_type=resolved_content_type,
                metadata=metadata,
            )
            version_id, version_seq = _record_version(
                source_id=source_id,
                object_key=stored["object_key"],
                backend=stored["backend"],
                bytes_size=stored["bytes"],
                url_or_ref=stored["url_or_ref"],
            )
            if not stored.get("version_id"):
                stored["version_id"] = version_id
            stored["version_seq"] = version_seq
            return stored
        except Exception:
            # S3 failures fallback to local object store in MVP mode.
            pass
    stored = _store_local(key=key, content=content)
    version_id, version_seq = _record_version(
        source_id=source_id,
        object_key=stored["object_key"],
        backend=stored["backend"],
        bytes_size=stored["bytes"],
        url_or_ref=stored["url_or_ref"],
    )
    stored["version_id"] = version_id
    stored["version_seq"] = version_seq
    return stored


def store_ingest_text(
    *,
    source_id: str,
    text: str,
    filename_hint: str = "document.txt",
    metadata: dict[str, str] | None = None,
) -> dict:
    payload = str(text or "").encode("utf-8", errors="ignore")
    return store_ingest_blob(
        source_id=source_id,
        filename=filename_hint,
        content=payload,
        content_type="text/plain; charset=utf-8",
        metadata=metadata,
    )


def list_object_versions(*, source_id: str, limit: int = 20) -> list[dict]:
    manifest = _version_manifest_file(source_id)
    if not manifest.exists():
        return []
    items: list[dict] = []
    for line in manifest.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            parsed = json.loads(line)
        except Exception:
            continue
        if isinstance(parsed, dict):
            items.append(parsed)
    items.reverse()
    return items[: max(1, min(int(limit), 200))]
