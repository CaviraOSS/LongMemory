#      __                      __  ___
#     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
#    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
#   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
#  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
#                     /____/                                 /____/
#
#  cavira oss (c) 2026  -  nullure (c) 2026
#  ----------------------------------------------------------
#  file  : packages/longmemory-py/tests/test_client.py
#  usage : exercises the zero-dependency Python HTTP SDK against a mocked transport

from __future__ import annotations

import asyncio
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import longmemory  # noqa: E402
from longmemory import AsyncLongMemory, LongMemory, LongMemoryConnectionError, LongMemoryError  # noqa: E402
from longmemory import client as client_module  # noqa: E402


class FakeResponse:
    def __init__(self, payload: bytes, status: int = 200) -> None:
        self._payload = payload
        self.status = status

    def read(self) -> bytes:
        return self._payload

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *_: object) -> None:
        return None


class RecordingTransport:
    def __init__(self, response: FakeResponse | Exception) -> None:
        self.response = response
        self.requests: list[object] = []

    def __call__(self, request: object, timeout: float | None = None) -> FakeResponse:
        self.requests.append((request, timeout))
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


class PythonClientTests(unittest.TestCase):
    def test_constructor_normalizes_base_url_and_rejects_bad_timeout(self) -> None:
        client = LongMemory("http://127.0.0.1:7331/", api_key="secret", user_id="alice")
        self.assertEqual(client.base_url, "http://127.0.0.1:7331")
        self.assertEqual(client.api_key, "secret")
        self.assertEqual(client.user_id, "alice")
        for bad_timeout in (0, -1):
            with self.assertRaises(ValueError):
                LongMemory(timeout=bad_timeout)

    def test_request_sends_auth_json_body_and_query_arrays(self) -> None:
        transport = RecordingTransport(FakeResponse(json.dumps({"data": {"ok": True}}).encode()))
        client = LongMemory(api_key="lm-secret", timeout=5.0)
        with patch.object(client_module, "urlopen", transport):
            result = client.timeline(text="deploy", entity_names=["atlas", "mira"], world_id=None)
        self.assertEqual(result, {"ok": True})
        request, timeout = transport.requests[0]
        self.assertEqual(timeout, 5.0)
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(
            request.full_url,
            "http://127.0.0.1:7331/v1/timeline?text=deploy&entity_names=atlas&entity_names=mira",
        )
        headers = {key.lower(): value for key, value in request.header_items()}
        self.assertEqual(headers["authorization"], "Bearer lm-secret")
        self.assertEqual(headers["accept"], "application/json")
        self.assertIn("longmemory-sdk/", headers["user-agent"])
        self.assertIsNone(request.data)

    def test_ingest_requires_user_id_and_posts_compact_json(self) -> None:
        transport = RecordingTransport(FakeResponse(json.dumps({"data": {"memory_id": "m1"}}).encode()))
        client = LongMemory(user_id="alice")
        with patch.object(client_module, "urlopen", transport):
            with self.assertRaises(ValueError):
                LongMemory().ingest("hello")
            result = client.ingest("hello", metadata={"source": "test"})
        self.assertEqual(result, {"memory_id": "m1"})
        request, _ = transport.requests[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data.decode("utf-8")), {
            "user_id": "alice",
            "text": "hello",
            "metadata": {"source": "test"},
        })
        headers = {key.lower(): value for key, value in request.header_items()}
        self.assertEqual(headers["content-type"], "application/json")

    def test_explain_escapes_memory_id_and_unwraps_plain_payloads(self) -> None:
        transport = RecordingTransport(FakeResponse(json.dumps({"status": "ok"}).encode()))
        with patch.object(client_module, "urlopen", transport):
            result = LongMemory().explain("id with slash/and spaces")
        self.assertEqual(result, {"status": "ok"})
        request, _ = transport.requests[0]
        self.assertEqual(request.full_url, "http://127.0.0.1:7331/v1/explain/id%20with%20slash%2Fand%20spaces")

    def test_http_error_envelope_maps_to_longmemory_error(self) -> None:
        payload = json.dumps({"error": {"code": "forbidden", "message": "nope"}, "meta": {"request_id": "r1"}}).encode()
        error = HTTPError("http://127.0.0.1:7331/v1/recall", 403, "Forbidden", {}, io.BytesIO(payload))
        transport = RecordingTransport(error)
        with patch.object(client_module, "urlopen", transport):
            with self.assertRaises(LongMemoryError) as caught:
                LongMemory().recall("hello")
        exc = caught.exception
        self.assertEqual(exc.status, 403)
        self.assertEqual(exc.code, "forbidden")
        self.assertEqual(str(exc), "nope")
        self.assertEqual(exc.meta, {"request_id": "r1"})

    def test_invalid_json_and_connection_failures_map_to_sdk_errors(self) -> None:
        transport = RecordingTransport(FakeResponse(b"not-json", 200))
        with patch.object(client_module, "urlopen", transport):
            with self.assertRaises(LongMemoryError) as caught:
                LongMemory().health()
        self.assertEqual(caught.exception.code, "invalid_response")
        self.assertEqual(caught.exception.status, 200)

        transport = RecordingTransport(FakeResponse(b"not-json", 502))
        http_error = HTTPError("http://127.0.0.1:7331/health", 502, "Bad Gateway", {}, io.BytesIO(b"not-json"))
        with patch.object(client_module, "urlopen", RecordingTransport(http_error)):
            with self.assertRaises(LongMemoryError) as caught_error:
                LongMemory().health()
        self.assertEqual(caught_error.exception.code, "invalid_response")
        self.assertEqual(caught_error.exception.status, 502)

        transport = RecordingTransport(URLError("connection refused"))
        with patch.object(client_module, "urlopen", transport):
            with self.assertRaises(LongMemoryConnectionError) as caught_connection:
                LongMemory().health()
        self.assertIn("Unable to reach LongMemory", str(caught_connection.exception))

    def test_success_response_error_envelope_raises(self) -> None:
        payload = json.dumps({"error": {"code": "bad_request", "message": "missing text"}}).encode()
        transport = RecordingTransport(FakeResponse(payload))
        with patch.object(client_module, "urlopen", transport):
            with self.assertRaises(LongMemoryError) as caught:
                LongMemory().recall("")
        self.assertEqual(caught.exception.code, "bad_request")
        self.assertIsNone(caught.exception.status)

    def test_sync_helpers_and_context_manager(self) -> None:
        transport = RecordingTransport(FakeResponse(json.dumps({"data": {"nodes": 1}}).encode()))
        with patch.object(client_module, "urlopen", transport):
            with LongMemory() as client:
                self.assertEqual(client.stats(), {"nodes": 1})
                self.assertEqual(client.worlds(zone="hot", limit=2), {"nodes": 1})
                self.assertEqual(client.world("w/1"), {"nodes": 1})
                self.assertEqual(client.entity("e 1"), {"nodes": 1})
            client.close()

    def test_async_facade_delegates_and_supports_context_manager(self) -> None:
        transport = RecordingTransport(FakeResponse(json.dumps({"data": {"hits": []}}).encode()))

        async def scenario() -> None:
            async with AsyncLongMemory(user_id="alice") as client:
                self.assertEqual(await client.health(), {"hits": []})
                self.assertEqual(await client.recall("query"), {"hits": []})
                await client.close()

        with patch.object(client_module, "urlopen", transport):
            asyncio.run(scenario())
        self.assertGreaterEqual(len(transport.requests), 2)

    def test_package_exposes_version_and_aliases(self) -> None:
        self.assertEqual(longmemory.Client, LongMemory)
        self.assertEqual(longmemory.Memory, LongMemory)
        self.assertRegex(longmemory.__version__, r"^\d+\.\d+\.\d+(?:\.\d+)?$")
        self.assertIn(f"longmemory-sdk/{longmemory.__version__}", Path(client_module.__file__).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
