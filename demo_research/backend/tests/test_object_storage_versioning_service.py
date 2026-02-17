from app.services.object_storage_service import list_object_versions, store_ingest_text


def test_object_storage_version_manifest_tracks_versions():
    source_id = "TEST-OBJ-VER-001"
    first = store_ingest_text(source_id=source_id, text="first version", filename_hint="doc.txt")
    second = store_ingest_text(source_id=source_id, text="second version", filename_hint="doc.txt")

    assert first.get("version_id")
    assert second.get("version_id")
    assert first.get("version_id") != second.get("version_id")
    assert int(second.get("version_seq") or 0) >= int(first.get("version_seq") or 0)

    versions = list_object_versions(source_id=source_id, limit=5)
    assert len(versions) >= 2
    assert versions[0].get("version_id") == second.get("version_id")
