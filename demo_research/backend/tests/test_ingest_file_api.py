import io

from app.models import SourceDocument


def test_ingest_file_upload(client):
    data = {
        "source_type": "external_intel",
        "source_format": "text",
        "files": (io.BytesIO(b"thermal process and cost insights"), "sample.txt"),
    }
    response = client.post(
        "/api/v1/ingest/files",
        data=data,
        content_type="multipart/form-data",
        headers={"Idempotency-Key": "file-ingest-key-1"},
    )
    assert response.status_code == 200
    body = response.get_json()
    assert body["ingest_mode"] == "file_upload"
    assert body["total_count"] >= 1


def test_ingest_file_upload_supports_five_formats(client):
    files = [
        (io.BytesIO(b"%PDF-1.4 thermal process evidence for FR1"), "sample_fr1.pdf"),
        (
            io.BytesIO(b"word document content about manufacturability and capex"),
            "sample_fr1.docx",
        ),
        (
            io.BytesIO(b"excel,rows,for,process_window,yield"),
            "sample_fr1.xlsx",
        ),
        (
            io.BytesIO(
                b"<html><body><h1>web intel</h1><p>competitor and peer trend signals</p></body></html>"
            ),
            "sample_fr1.html",
        ),
        (
            io.BytesIO(b"ocr extracted text from scanned patent claims and legal status"),
            "sample_fr1.png",
        ),
    ]
    data = {
        "source_type": "external_intel",
        "files": files,
    }
    response = client.post(
        "/api/v1/ingest/files",
        data=data,
        content_type="multipart/form-data",
        headers={"Idempotency-Key": "file-ingest-key-fr1-five-formats"},
    )
    assert response.status_code == 200
    body = response.get_json()
    assert body["ingest_mode"] == "file_upload"
    assert body["total_count"] == 5
    assert body["failed_count"] == 0
    assert body["success_count"] >= 5
    supported = set(body.get("supported_formats") or [])
    assert {"pdf", "word", "excel", "web", "ocr"}.issubset(supported)


def test_ingest_file_upload_persists_object_reference(client, app):
    data = {
        "source_type": "external_intel",
        "source_format": "text",
        "files": (io.BytesIO(b"object storage persistence test payload"), "object_ref_test.txt"),
    }
    response = client.post(
        "/api/v1/ingest/files",
        data=data,
        content_type="multipart/form-data",
        headers={"Idempotency-Key": "file-ingest-key-object-ref"},
    )
    assert response.status_code == 200
    with app.app_context():
        doc = (
            SourceDocument.query.filter(SourceDocument.source_id.like("EXTERNAL_INTEL-%"))
            .order_by(SourceDocument.created_at.desc())
            .first()
        )
        assert doc is not None
        assert str(doc.url_or_ref).startswith(("file://", "s3://"))
