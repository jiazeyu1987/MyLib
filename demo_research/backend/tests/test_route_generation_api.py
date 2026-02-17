def test_route_generation_structure(client):
    response = client.post(
        "/api/v1/routes/generate",
        json={
            "objective": "improve thermal conductivity with existing line compatibility",
            "constraints": {"target_unit_cost": 1.2},
            "min_routes": 3,
        },
    )
    assert response.status_code == 200
    body = response.get_json()
    routes = body["route_candidates"]
    assert body["count"] >= 2
    assert len(routes) >= 2

    for route in routes:
        assert route.get("route_code")
        assert route.get("route_name")
        assert isinstance(route.get("key_experiments"), list)
        assert len(route.get("key_experiments")) >= 1
        comparison = route.get("comparison") or {}
        assert "technical_dimension" in comparison
        assert "manufacturing_dimension" in comparison
        assert "cost_dimension" in comparison
