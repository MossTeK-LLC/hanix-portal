"""Small authenticated runtime status portal."""

import argparse
import json
import os
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs

import etcd3


class ClusterReader:
    """Read live node and leadership records from etcd."""

    def __init__(self, endpoints: tuple[str, ...]) -> None:
        """Store the configured etcd endpoints."""
        self._endpoints = endpoints

    def status(self) -> dict[str, Any]:
        """Return categorized live cluster records without caching state."""
        for endpoint in self._endpoints:
            try:
                client = etcd3.client(host=endpoint, port=2379, timeout=2)
                records = self._records(client)
                leader = client.get("/hanix/v1/leadership/controller")[0]
                client.close()
                return {
                    "nodes": self._category(records, "/nodes/"),
                    "assignments": self._category(records, "/assignments/"),
                    "deployments": self._category(records, "/deploy-jobs/"),
                    "intents": self._category(records, "/intents/"),
                    "controller": leader.decode() if leader else None,
                }
            except Exception:
                continue
        return {"nodes": {}, "controller": None, "state": "unknown"}

    def _records(self, client: Any) -> dict[str, Any]:
        """Read and decode the versioned runtime namespace from etcd."""
        records: dict[str, Any] = {}
        for value, metadata in client.get_prefix("/hanix/v1/"):
            key = metadata.key.decode()
            raw = value.decode()
            try:
                records[key] = json.loads(raw)
            except json.JSONDecodeError:
                records[key] = raw
        return records

    def _category(self, records: dict[str, Any], marker: str) -> dict[str, Any]:
        """Select records below one runtime namespace marker."""
        return {key: value for key, value in records.items() if marker in key}


class PortalHandler(BaseHTTPRequestHandler):
    """Serve login-protected HTML and JSON cluster status."""

    reader: ClusterReader
    token: str
    admin_user: str
    admin_password: str
    sessions: dict[str, str] = {}

    def do_GET(self) -> None:
        """Serve health, login, status, or the usable portal page."""
        if self.path == "/health":
            self._respond(200, {"status": "ok"})
            return
        if self.path == "/api/status":
            if not self._authenticated():
                self._respond(401, {"error": "authentication required"})
                return
            self._respond(200, self.reader.status())
            return
        if self.path == "/" or self.path == "/index.html":
            if not self._authenticated():
                self._login_page()
                return
            self._html()
            return
        self._respond(404, {"error": "not found"})

    def do_POST(self) -> None:
        """Authenticate the administrator and establish a browser session."""
        if self.path != "/login":
            self._respond(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        fields = parse_qs(self.rfile.read(length).decode(), keep_blank_values=True)
        username = fields.get("username", [""])[0]
        password = fields.get("password", [""])[0]
        if not secrets.compare_digest(username, self.admin_user) or not secrets.compare_digest(
            password, self.admin_password
        ):
            self._login_page("Invalid administrator credentials.", 401)
            return
        session = secrets.token_urlsafe(32)
        self.sessions[session] = username
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header(
            "Set-Cookie", f"hanix_session={session}; HttpOnly; Secure; SameSite=Strict; Path=/"
        )
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _authenticated(self) -> bool:
        """Return whether the request has a valid session or bearer token."""
        authorization = self.headers.get("Authorization")
        if authorization == f"Bearer {self.token}":
            return True
        cookie = self.headers.get("Cookie", "")
        session = next(
            (part.split("=", 1)[1] for part in cookie.split("; ") if part.startswith("hanix_session=")),
            "",
        )
        return session in self.sessions

    def _respond(self, code: int, payload: dict[str, Any]) -> None:
        """Write a JSON response with an explicit content type."""
        body = json.dumps(payload, sort_keys=True).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _html(self) -> None:
        """Render the current status through the authenticated page."""
        status = self.reader.status()
        body = (
            "<!doctype html><title>HaNix Portal</title>"
            "<h1>HaNix Portal</h1><p>Live cluster status</p>"
            f"<pre>{json.dumps(status, indent=2, sort_keys=True)}</pre>"
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _login_page(self, message: str = "", code: int = 200) -> None:
        """Render the administrator login form without disclosing credentials."""
        escaped = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        body = (
            "<!doctype html><meta charset='utf-8'><title>HaNix Portal Login</title>"
            "<h1>HaNix Portal</h1><h2>Administrator sign in</h2>"
            f"<p>{escaped}</p>"
            "<form method='post' action='/login'>"
            "<label>Username <input name='username' autocomplete='username' required></label><br>"
            "<label>Password <input name='password' type='password' autocomplete='current-password' required></label><br>"
            "<button type='submit'>Sign in</button></form>"
        ).encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        """Keep request logs concise and free of authorization headers."""


class PortalServer:
    """Run the portal HTTP server with injected status dependencies."""

    def __init__(
        self,
        host: str,
        port: int,
        reader: ClusterReader,
        token: str,
        admin_user: str,
        admin_password: str,
    ) -> None:
        """Configure the bound address and authenticated handler state."""
        handler = type("ConfiguredPortalHandler", (PortalHandler,), {})
        handler.reader = reader
        handler.token = token
        handler.admin_user = admin_user
        handler.admin_password = admin_password
        self._server = ThreadingHTTPServer((host, port), handler)

    def serve(self) -> None:
        """Serve requests until systemd terminates the process."""
        self._server.serve_forever()


def main() -> None:
    """Run the portal entrypoint."""
    parser = argparse.ArgumentParser(prog="hanix-portal")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--endpoint", action="append", default=None)
    arguments = parser.parse_args()
    token = os.environ.get("HANIX_PORTAL_TOKEN", "")
    admin_user = os.environ.get("HANIX_PORTAL_ADMIN_USER", "admin")
    admin_password = os.environ.get("HANIX_PORTAL_ADMIN_PASSWORD", "")
    if not token or not admin_password:
        raise RuntimeError("portal token and administrator password are required")
    endpoints = tuple(arguments.endpoint or ["127.0.0.1"])
    PortalServer(
        arguments.host,
        arguments.port,
        ClusterReader(endpoints),
        token,
        admin_user,
        admin_password,
    ).serve()
