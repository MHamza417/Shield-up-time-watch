import http.client
import ipaddress
import socket
import ssl
import time
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

from app.targets import resolve_public_target

REQUEST_TIMEOUT_SECONDS = 10


class PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, host: str, port: int, address: str):
        super().__init__(host, port, timeout=REQUEST_TIMEOUT_SECONDS)
        self.address = address

    def connect(self) -> None:
        self.sock = socket.create_connection((self.address, self.port), self.timeout)


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(
        self,
        host: str,
        port: int,
        address: str,
        context: ssl.SSLContext,
    ):
        super().__init__(
            host,
            port,
            timeout=REQUEST_TIMEOUT_SECONDS,
            context=context,
        )
        self.address = address

    def connect(self) -> None:
        raw_socket = socket.create_connection((self.address, self.port), self.timeout)
        try:
            self.sock = self._context.wrap_socket(raw_socket, server_hostname=self.host)
        except Exception:
            raw_socket.close()
            raise


def _authority(hostname: str, port: int | None) -> str:
    try:
        address = ipaddress.ip_address(hostname)
        host = f"[{address.compressed}]" if address.version == 6 else address.compressed
    except ValueError:
        host = hostname.encode("idna").decode("ascii")
    return f"{host}:{port}" if port is not None else host


def _ascii_hostname(hostname: str) -> str:
    try:
        return ipaddress.ip_address(hostname).compressed
    except ValueError:
        return hostname.encode("idna").decode("ascii")


def _request_target(path: str, query: str) -> str:
    target = quote(path or "/", safe="/%:@!$&'()*+,;=-._~")
    if query:
        target += "?" + quote(query, safe="/%?:@!$&'()*+,;=-._~")
    return target


def _request_once(
    scheme: str,
    hostname: str,
    port: int,
    address: str,
    request_target: str,
    verify_tls: bool,
) -> tuple[int, dict[str, str], dict | None]:
    if scheme == "https":
        context = (
            ssl.create_default_context()
            if verify_tls
            else ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        )
        if not verify_tls:
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
        connection = PinnedHTTPSConnection(hostname, port, address, context)
    else:
        connection = PinnedHTTPConnection(hostname, port, address)

    try:
        connection.connect()
        certificate = connection.sock.getpeercert() if scheme == "https" else None
        connection.request(
            "GET",
            request_target,
            headers={
                "Host": _authority(
                    hostname,
                    port if port != (443 if scheme == "https" else 80) else None,
                ),
                "User-Agent": "ShieldAuditReport/0.1",
                "Accept": "*/*",
                "Connection": "close",
                "Range": "bytes=0-0",
            },
        )
        response = connection.getresponse()
        headers: dict[str, list[str]] = {}
        for name, value in response.getheaders():
            headers.setdefault(name.lower(), []).append(value.strip())
        return response.status, {key: ", ".join(values) for key, values in headers.items()}, certificate
    finally:
        connection.close()


def _issuer_name(certificate: dict) -> str | None:
    issuer = certificate.get("issuer", ())
    names = [f"{key}={value}" for group in issuer for key, value in group]
    return ", ".join(names) or None


def _certificate_result(certificate: dict | None, checked: bool, error: str | None = None) -> dict:
    if not checked:
        return {"checked": False, "valid": None, "error": None}
    if error or not certificate:
        return {
            "checked": True,
            "valid": False,
            "issuer": _issuer_name(certificate or {}),
            "expires_at": None,
            "days_remaining": None,
            "error": error or "No certificate was presented.",
        }

    expires_at = datetime.fromtimestamp(
        ssl.cert_time_to_seconds(certificate["notAfter"]),
        timezone.utc,
    )
    not_before = datetime.fromtimestamp(
        ssl.cert_time_to_seconds(certificate["notBefore"]),
        timezone.utc,
    )
    days_remaining = int((expires_at - datetime.now(timezone.utc)).total_seconds() // 86400)
    return {
        "checked": True,
        "valid": True,
        "issuer": _issuer_name(certificate),
        "not_before": not_before.isoformat(),
        "expires_at": expires_at.isoformat(),
        "days_remaining": days_remaining,
        "error": None,
    }


def _header_results(headers: dict[str, str], https: bool) -> dict[str, dict]:
    csp = headers.get("content-security-policy", "")
    frame_ancestors = any(
        directive.strip().lower().startswith("frame-ancestors ")
        or directive.strip().lower() == "frame-ancestors"
        for directive in csp.split(";")
    )
    checks = {
        "strict-transport-security": (https, bool(headers.get("strict-transport-security"))),
        "content-security-policy": (True, bool(csp)),
        "x-content-type-options": (
            True,
            headers.get("x-content-type-options", "").strip().lower() == "nosniff",
        ),
        "x-frame-options": (
            True,
            bool(headers.get("x-frame-options")) or frame_ancestors,
        ),
        "referrer-policy": (True, bool(headers.get("referrer-policy"))),
        "permissions-policy": (True, bool(headers.get("permissions-policy"))),
    }
    return {
        name: {
            "applicable": applicable,
            "present": bool(headers.get(name)),
            "value": headers.get(name),
            "pass": passed if applicable else None,
        }
        for name, (applicable, passed) in checks.items()
    }


def audit_website(url: str) -> dict:
    normalized_url, addresses = resolve_public_target(url)
    parsed = urlsplit(normalized_url)
    hostname = parsed.hostname
    if hostname is None:
        raise ValueError("The audit URL does not contain a hostname.")

    scheme = parsed.scheme.lower()
    port = parsed.port or (443 if scheme == "https" else 80)
    hostname = _ascii_hostname(hostname)
    request_target = _request_target(parsed.path, parsed.query)
    started_at = time.monotonic()
    request_error = None
    tls_error = None
    status_code = None
    response_headers: dict[str, str] = {}
    certificate = None

    for address in addresses:
        try:
            status_code, response_headers, certificate = _request_once(
                scheme, hostname, port, address, request_target, verify_tls=True
            )
            break
        except ssl.SSLCertVerificationError as exc:
            tls_error = str(exc)
            try:
                status_code, response_headers, certificate = _request_once(
                    scheme, hostname, port, address, request_target, verify_tls=False
                )
                break
            except (OSError, ssl.SSLError, http.client.HTTPException, TimeoutError) as fallback_error:
                request_error = str(fallback_error)
        except (OSError, ssl.SSLError, http.client.HTTPException, TimeoutError) as exc:
            request_error = str(exc)

    if status_code is None and not request_error and not tls_error:
        request_error = "No public IP address could be reached."

    ssl_result = _certificate_result(
        certificate,
        checked=scheme == "https",
        error=tls_error,
    )
    if scheme == "https" and status_code is None and not tls_error:
        ssl_result["valid"] = False
        ssl_result["error"] = request_error or "TLS connection failed."

    return {
        "url": normalized_url,
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "duration_ms": round((time.monotonic() - started_at) * 1000),
        "http": {
            "reachable": status_code is not None,
            "status_code": status_code,
            "redirect_not_followed": status_code is not None and 300 <= status_code < 400,
            "error": request_error,
        },
        "ssl": ssl_result,
        "security_headers": _header_results(response_headers, https=scheme == "https"),
    }
