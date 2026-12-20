import asyncio
import json

import pytest

from app import lighthouse


def test_proxy_allows_only_the_registered_host(monkeypatch):
    monkeypatch.setattr(
        lighthouse,
        "resolve_public_target",
        lambda _url: ("https://client.example/", ("93.184.216.34",)),
    )
    proxy = lighthouse.TargetRestrictedProxy("https://client.example")

    assert proxy._public_addresses("CLIENT.EXAMPLE.", 443, "https") == (
        "93.184.216.34",
    )
    with pytest.raises(lighthouse.ProxyAccessDenied, match="outside"):
        proxy._public_addresses("other.example", 443, "https")


def test_proxy_rejects_private_dns_rebinding(monkeypatch):
    def private_target(_url):
        raise ValueError("Private, local, and reserved IP addresses are not allowed.")

    monkeypatch.setattr(lighthouse, "resolve_public_target", private_target)
    proxy = lighthouse.TargetRestrictedProxy("https://client.example")

    with pytest.raises(lighthouse.ProxyAccessDenied, match="non-public"):
        proxy._public_addresses("client.example", 443, "https")


def test_proxy_blocks_cross_host_connect_without_network_access():
    async def exercise_proxy():
        proxy = lighthouse.TargetRestrictedProxy("https://client.example")
        server = await asyncio.start_server(proxy.handle, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        try:
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(
                b"CONNECT other.example:443 HTTP/1.1\r\n"
                b"Host: other.example:443\r\n\r\n"
            )
            await writer.drain()
            response = await reader.read()
            writer.close()
            await writer.wait_closed()
            assert response.startswith(b"HTTP/1.1 403 Forbidden")
        finally:
            server.close()
            await server.wait_closed()

    asyncio.run(exercise_proxy())


def test_lighthouse_runner_result_is_parsed_without_scanning_a_site(monkeypatch):
    calls = {}

    class FakeProcess:
        returncode = 0

        async def communicate(self):
            return (
                json.dumps(
                    {
                        "score": 87,
                        "metrics": {"largest-contentful-paint": {"display_value": "2.1 s"}},
                        "opportunities": [],
                    }
                ).encode(),
                b"",
            )

        def kill(self):
            raise AssertionError("A successful runner must not be killed.")

    async def fake_create_subprocess_exec(*args, **kwargs):
        calls["args"] = args
        calls["kwargs"] = kwargs
        return FakeProcess()

    monkeypatch.setattr(
        lighthouse.asyncio,
        "create_subprocess_exec",
        fake_create_subprocess_exec,
    )

    result = asyncio.run(lighthouse.run_lighthouse("https://client.example"))

    assert result["score"] == 87
    assert calls["args"][0] == "node"
    assert calls["args"][1].endswith("lighthouse_runner.mjs")
    assert calls["kwargs"]["stdout"] == asyncio.subprocess.PIPE
