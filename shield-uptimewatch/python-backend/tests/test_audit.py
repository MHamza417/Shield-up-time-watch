import socket
import ssl
from datetime import datetime, timedelta, timezone

import pytest

from app import audit


class FakeResponse:
    def __init__(self, status, headers):
        self.status = status
        self._headers = headers

    def getheaders(self):
        return list(self._headers.items())


def test_audit_blocks_private_dns_results_before_connecting(monkeypatch):
    monkeypatch.setattr(
        "app.targets.socket.getaddrinfo",
        lambda *_args, **_kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 80)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.168.1.10", 80)),
        ],
    )
    monkeypatch.setattr(
        audit,
        "PinnedHTTPConnection",
        lambda *_args, **_kwargs: pytest.fail("private address must never be connected"),
    )

    with pytest.raises(ValueError, match="Private"):
        audit.audit_website("http://client.example")


def test_audit_pins_public_ip_and_does_not_follow_redirects(monkeypatch):
    connected = {}

    class FakeConnection:
        def __init__(self, host, port, address):
            connected.update({"host": host, "port": port, "address": address, "requests": 0})

        def connect(self):
            return None

        def request(self, method, path, headers):
            connected["requests"] += 1
            connected["method"] = method
            connected["path"] = path
            connected["headers"] = headers

        def getresponse(self):
            return FakeResponse(
                302,
                {
                    "Location": "http://127.0.0.1/admin",
                    "Content-Security-Policy": "frame-ancestors 'none'",
                    "X-Content-Type-Options": "nosniff",
                },
            )

        def close(self):
            return None

    monkeypatch.setattr(
        audit,
        "resolve_public_target",
        lambda url: (url, ("93.184.216.34",)),
    )
    monkeypatch.setattr(audit, "PinnedHTTPConnection", FakeConnection)

    result = audit.audit_website("http://client.example/path?q=1")

    assert connected["address"] == "93.184.216.34"
    assert connected["method"] == "GET"
    assert connected["path"] == "/path?q=1"
    assert connected["headers"]["Host"] == "client.example"
    assert connected["requests"] == 1
    assert result["http"]["redirect_not_followed"] is True
    assert result["security_headers"]["x-frame-options"]["pass"] is True
    assert result["security_headers"]["x-content-type-options"]["pass"] is True
    assert result["security_headers"]["strict-transport-security"]["applicable"] is False


def test_valid_https_certificate_expiry_is_recorded(monkeypatch):
    future = datetime.now(timezone.utc) + timedelta(days=40)
    past = datetime.now(timezone.utc) - timedelta(days=10)
    certificate = {
        "notBefore": past.strftime("%b %d %H:%M:%S %Y GMT"),
        "notAfter": future.strftime("%b %d %H:%M:%S %Y GMT"),
        "issuer": ((("commonName", "Test CA"),),),
    }

    class FakeSocket:
        def getpeercert(self):
            return certificate

    class FakeConnection:
        def __init__(self, host, port, address, context):
            self.sock = FakeSocket()

        def connect(self):
            return None

        def request(self, *_args, **_kwargs):
            return None

        def getresponse(self):
            return FakeResponse(200, {"Strict-Transport-Security": "max-age=31536000"})

        def close(self):
            return None

    monkeypatch.setattr(
        audit,
        "resolve_public_target",
        lambda url: (url, ("93.184.216.34",)),
    )
    monkeypatch.setattr(audit, "PinnedHTTPSConnection", FakeConnection)

    result = audit.audit_website("https://client.example")

    assert result["ssl"]["valid"] is True
    assert result["ssl"]["days_remaining"] >= 39
    assert result["ssl"]["issuer"] == "commonName=Test CA"
    assert result["security_headers"]["strict-transport-security"]["pass"] is True


def test_invalid_tls_is_reported_and_headers_are_still_checked(monkeypatch):
    connection_modes = []

    class FakeSocket:
        def getpeercert(self):
            return {}

    class FakeConnection:
        def __init__(self, _host, _port, _address, context):
            self.context = context
            self.sock = FakeSocket()

        def connect(self):
            connection_modes.append(self.context.verify_mode)
            if self.context.verify_mode != ssl.CERT_NONE:
                raise ssl.SSLCertVerificationError("certificate has expired")

        def request(self, *_args, **_kwargs):
            return None

        def getresponse(self):
            return FakeResponse(200, {"Content-Security-Policy": "default-src 'self'"})

        def close(self):
            return None

    monkeypatch.setattr(
        audit,
        "resolve_public_target",
        lambda url: (url, ("93.184.216.34",)),
    )
    monkeypatch.setattr(audit, "PinnedHTTPSConnection", FakeConnection)

    result = audit.audit_website("https://client.example")

    assert connection_modes == [ssl.CERT_REQUIRED, ssl.CERT_NONE]
    assert result["ssl"]["valid"] is False
    assert "certificate has expired" in result["ssl"]["error"]
    assert result["http"]["status_code"] == 200
    assert result["security_headers"]["content-security-policy"]["pass"] is True
