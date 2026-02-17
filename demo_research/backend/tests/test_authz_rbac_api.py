def test_query_rejects_unknown_role_in_strict_mode(client):
    client.application.config["AUTHZ_ALLOW_LEGACY_ANON"] = False
    resp = client.post(
        "/api/v1/query",
        json={"query_text": "thermal route"},
        headers={"X-User-Role": "unknown_role"},
    )
    assert resp.status_code == 400
    body = resp.get_json()
    assert body["error"]["code"] == "E0001"


def test_query_allows_intel_analyst_role(client):
    client.application.config["AUTHZ_ALLOW_LEGACY_ANON"] = False
    resp = client.post(
        "/api/v1/query",
        json={"query_text": "thermal route"},
        headers={"X-User-Role": "intel_analyst"},
    )
    assert resp.status_code == 200

