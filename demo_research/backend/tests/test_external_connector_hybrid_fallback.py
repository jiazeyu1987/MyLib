from app.services.external_connectors import ConnectorFetchResult, CompetitorIntelConnector


def test_google_news_hybrid_falls_back_to_mock_on_empty_live(monkeypatch):
    connector = CompetitorIntelConnector()

    def _fake_live_fetch(*, last_cursor, limit):
        return ConnectorFetchResult(
            documents=[],
            next_cursor=str(last_cursor or "0"),
            latest_published_at=None,
            provider="google_news_competitor",
        )

    monkeypatch.setattr(connector, "_live_fetch", _fake_live_fetch)

    result = connector.incremental_fetch(
        last_cursor="0",
        last_published_at=None,
        limit=5,
        time_window="24m",
        connector_mode="hybrid",
    )
    assert len(result.documents) == 5
    assert "hybrid-fallback" in str(result.provider)

