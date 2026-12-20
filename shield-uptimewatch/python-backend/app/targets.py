import ipaddress
import socket
from urllib.parse import urlsplit, urlunsplit


def resolve_public_target(url: str) -> tuple[str, tuple[str, ...]]:
    try:
        parsed = urlsplit(url.strip())
        hostname = parsed.hostname
        username = parsed.username
        password = parsed.password
    except ValueError as exc:
        raise ValueError("Enter a valid public HTTP or HTTPS website URL.") from exc

    if (
        parsed.scheme.lower() not in {"http", "https"}
        or not hostname
        or any(ord(char) < 32 or ord(char) == 127 for char in url)
        or username is not None
        or password is not None
        or parsed.fragment
    ):
        raise ValueError("Enter a valid public HTTP or HTTPS website URL.")

    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("The website URL contains an invalid port.") from exc
    if port is None:
        port = 443 if parsed.scheme.lower() == "https" else 80
    if not 1 <= port <= 65535:
        raise ValueError("The website URL contains an invalid port.")

    try:
        addresses = {
            ipaddress.ip_address(result[4][0].split("%", 1)[0])
            for result in socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
        }
    except (OSError, ValueError) as exc:
        raise ValueError("The website hostname could not be resolved.") from exc

    if not addresses or any(not address.is_global for address in addresses):
        raise ValueError("Private, local, and reserved IP addresses are not allowed.")

    normalized_url = urlunsplit(
        (parsed.scheme.lower(), parsed.netloc.lower(), parsed.path or "/", parsed.query, "")
    )
    return normalized_url, tuple(sorted(address.compressed for address in addresses))


def validate_public_target(url: str) -> str:
    normalized_url, _addresses = resolve_public_target(url)
    return normalized_url
