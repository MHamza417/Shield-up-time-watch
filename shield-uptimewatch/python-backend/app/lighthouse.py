import asyncio
import ipaddress
import json
import logging
import os
import socket
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from app.targets import resolve_public_target

logger = logging.getLogger(__name__)
_HEADER_LIMIT = 65536
_CONNECT_TIMEOUT_SECONDS = 10
_RESPONSE_TIMEOUT_SECONDS = 120


class LighthouseError(RuntimeError):
    pass


class ProxyAccessDenied(Exception):
    pass


def _canonical_host(hostname: str) -> str:
    try:
        return ipaddress.ip_address(hostname).compressed
    except ValueError:
        return hostname.rstrip(".").encode("idna").decode("ascii").lower()


class TargetRestrictedProxy:
    def __init__(self, url: str):
        parsed = urlsplit(url)
        if not parsed.hostname:
            raise LighthouseError("Lighthouse URL has no hostname.")
        self.hostname = _canonical_host(parsed.hostname)
        self.allowed_ports = {80, 443}
        self.blocked_requests = 0
        if parsed.port is not None:
            self.allowed_ports.add(parsed.port)

    def _public_addresses(self, hostname: str, port: int, scheme: str) -> tuple[str, ...]:
        if (
            _canonical_host(hostname) != self.hostname
            or port not in self.allowed_ports
            or scheme not in {"http", "https"}
        ):
            raise ProxyAccessDenied("Lighthouse request is outside the authorized website.")

        host = f"[{hostname}]" if ":" in hostname else hostname
        default_port = 443 if scheme == "https" else 80
        netloc = host if port == default_port else f"{host}:{port}"
        try:
            _normalized_url, addresses = resolve_public_target(
                urlunsplit((scheme, netloc, "/", "", ""))
            )
        except ValueError as exc:
            raise ProxyAccessDenied(
                "Lighthouse target resolved to a non-public address."
            ) from exc
        return addresses

    async def _open_public_connection(
        self,
        hostname: str,
        port: int,
        scheme: str,
    ) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        addresses = await asyncio.to_thread(
            self._public_addresses,
            hostname,
            port,
            scheme,
        )
        errors: list[OSError] = []
        for address in addresses:
            try:
                return await asyncio.wait_for(
                    asyncio.open_connection(address, port),
                    timeout=_CONNECT_TIMEOUT_SECONDS,
                )
            except OSError as exc:
                errors.append(exc)
        if errors:
            raise ProxyAccessDenied("No resolved public address could be reached.") from errors[-1]
        raise ProxyAccessDenied("The authorized website has no public IP addresses.")

    @staticmethod
    async def _write_error(writer: asyncio.StreamWriter, code: int, phrase: str) -> None:
        body = f"{code} {phrase}\n".encode("ascii")
        writer.write(
            b"HTTP/1.1 "
            + f"{code} {phrase}\r\n".encode("ascii")
            + b"Connection: close\r\nContent-Type: text/plain\r\nContent-Length: "
            + str(len(body)).encode("ascii")
            + b"\r\n\r\n"
            + body
        )
        await writer.drain()

    async def _tunnel(
        self,
        client_reader: asyncio.StreamReader,
        client_writer: asyncio.StreamWriter,
        remote_reader: asyncio.StreamReader,
        remote_writer: asyncio.StreamWriter,
    ) -> None:
        async def copy_stream(
            reader: asyncio.StreamReader,
            writer: asyncio.StreamWriter,
            timeout: float | None = None,
        ) -> None:
            while True:
                read = reader.read(65536)
                chunk = (
                    await asyncio.wait_for(read, timeout=timeout)
                    if timeout is not None
                    else await read
                )
                if not chunk:
                    return
                writer.write(chunk)
                await writer.drain()

        tasks = {
            asyncio.create_task(copy_stream(client_reader, remote_writer)),
            asyncio.create_task(
                copy_stream(
                    remote_reader,
                    client_writer,
                    timeout=_RESPONSE_TIMEOUT_SECONDS,
                )
            ),
        }
        _done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _handle_connect(
        self,
        authority: str,
        client_reader: asyncio.StreamReader,
        client_writer: asyncio.StreamWriter,
    ) -> None:
        parsed = urlsplit(f"//{authority}")
        if not parsed.hostname or parsed.username or parsed.password or parsed.path:
            raise ProxyAccessDenied("Invalid HTTPS proxy authority.")
        port = parsed.port or 443
        remote_reader, remote_writer = await self._open_public_connection(
            parsed.hostname,
            port,
            "https",
        )
        try:
            client_writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            await client_writer.drain()
            await self._tunnel(
                client_reader,
                client_writer,
                remote_reader,
                remote_writer,
            )
        finally:
            remote_writer.close()
            await remote_writer.wait_closed()

    async def _handle_http(
        self,
        method: str,
        request_target: str,
        version: str,
        headers: list[bytes],
        client_reader: asyncio.StreamReader,
        client_writer: asyncio.StreamWriter,
    ) -> None:
        if method not in {"GET", "HEAD"}:
            await self._write_error(client_writer, 405, "Method Not Allowed")
            return

        parsed = urlsplit(request_target)
        if parsed.scheme.lower() != "http" or not parsed.hostname:
            raise ProxyAccessDenied("Only absolute HTTP proxy requests are allowed.")
        hostname = parsed.hostname
        port = parsed.port or 80
        host_header = next(
            (
                line.split(b":", 1)[1].strip().decode("ascii")
                for line in headers
                if line.lower().startswith(b"host:")
            ),
            "",
        )
        host_parts = urlsplit(f"//{host_header}")
        if (
            not host_parts.hostname
            or _canonical_host(host_parts.hostname) != _canonical_host(hostname)
            or (host_parts.port or 80) != port
        ):
            raise ProxyAccessDenied("HTTP Host header does not match the request target.")

        remote_reader, remote_writer = await self._open_public_connection(
            hostname,
            port,
            "http",
        )
        try:
            path = parsed.path or "/"
            if parsed.query:
                path += f"?{parsed.query}"
            outgoing_headers = [
                line
                for line in headers
                if not line.lower().startswith(
                    (b"connection:", b"proxy-connection:", b"proxy-authorization:")
                )
            ]
            outgoing_headers.append(b"Connection: close")
            request = (
                f"{method} {path} {version}\r\n".encode("ascii")
                + b"\r\n".join(outgoing_headers)
                + b"\r\n\r\n"
            )
            remote_writer.write(request)
            await remote_writer.drain()
            while True:
                chunk = await asyncio.wait_for(
                    remote_reader.read(65536),
                    timeout=_RESPONSE_TIMEOUT_SECONDS,
                )
                if not chunk:
                    break
                client_writer.write(chunk)
                await client_writer.drain()
        finally:
            remote_writer.close()
            await remote_writer.wait_closed()

    async def handle(
        self,
        client_reader: asyncio.StreamReader,
        client_writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_headers = await asyncio.wait_for(
                client_reader.readuntil(b"\r\n\r\n"),
                timeout=_CONNECT_TIMEOUT_SECONDS,
            )
            if len(raw_headers) > _HEADER_LIMIT:
                await self._write_error(client_writer, 431, "Request Header Fields Too Large")
                return
            lines = raw_headers[:-4].split(b"\r\n")
            method, target, version = lines[0].decode("ascii").split(" ", 2)
            if version not in {"HTTP/1.0", "HTTP/1.1"}:
                await self._write_error(client_writer, 400, "Bad Request")
                return
            if method == "CONNECT":
                await self._handle_connect(target, client_reader, client_writer)
            else:
                await self._handle_http(
                    method,
                    target,
                    version,
                    lines[1:],
                    client_reader,
                    client_writer,
                )
        except ProxyAccessDenied:
            self.blocked_requests += 1
            logger.info("Blocked Lighthouse proxy request outside its authorized target.")
            if not client_writer.is_closing():
                await self._write_error(client_writer, 403, "Forbidden")
        except (
            asyncio.IncompleteReadError,
            asyncio.LimitOverrunError,
            asyncio.TimeoutError,
            UnicodeDecodeError,
            ValueError,
        ):
            if not client_writer.is_closing():
                await self._write_error(client_writer, 400, "Bad Request")
        except Exception:
            logger.exception("Lighthouse restricted proxy request failed.")
            if not client_writer.is_closing():
                await self._write_error(client_writer, 502, "Bad Gateway")
        finally:
            client_writer.close()
            await client_writer.wait_closed()


async def run_lighthouse(url: str) -> dict:
    proxy = TargetRestrictedProxy(url)
    server = await asyncio.start_server(proxy.handle, "127.0.0.1", 0)
    proxy_port = server.sockets[0].getsockname()[1]
    runner = Path(__file__).with_name("lighthouse_runner.mjs")
    process: asyncio.subprocess.Process | None = None
    try:
        try:
            process = await asyncio.create_subprocess_exec(
                os.environ.get("NODE_BINARY", "node"),
                str(runner),
                url,
                str(proxy_port),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except FileNotFoundError as exc:
            raise LighthouseError(
                "Lighthouse runtime is unavailable; install Node.js and Chromium."
            ) from exc

        try:
            stdout, stderr = await asyncio.wait_for(
                process.communicate(),
                timeout=120,
            )
        except asyncio.TimeoutError as exc:
            process.kill()
            await process.communicate()
            raise LighthouseError("Lighthouse exceeded its 120-second time limit.") from exc

        if process.returncode != 0:
            detail = stderr.decode("utf-8", errors="replace").strip()
            raise LighthouseError(
                f"Lighthouse process exited with status {process.returncode}: "
                f"{detail[:500] or 'No error details were returned.'}"
            )
        try:
            result = json.loads(stdout)
        except json.JSONDecodeError as exc:
            raise LighthouseError("Lighthouse returned invalid JSON.") from exc
        if not isinstance(result, dict) or not isinstance(result.get("score"), int):
            raise LighthouseError("Lighthouse returned an incomplete performance result.")
        result["restricted_requests"] = proxy.blocked_requests
        return result
    finally:
        if process is not None and process.returncode is None:
            process.kill()
            await process.wait()
        server.close()
        await server.wait_closed()
