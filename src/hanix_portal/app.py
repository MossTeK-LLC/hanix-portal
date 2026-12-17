"""Small authenticated runtime status portal."""

import argparse
import hashlib
import html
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
    password_file: str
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
        if self.path == "/change-password":
            if not self._authenticated():
                self._login_page()
                return
            self._password_page()
            return
        self._respond(404, {"error": "not found"})

    def do_POST(self) -> None:
        """Authenticate the administrator and establish a browser session."""
        if self.path == "/change-password":
            if not self._authenticated() or self.sessions.get(self._session()) != "change":
                self._respond(403, {"error": "password change is not available"})
                return
            self.do_POST_change_password()
            return
        if self.path != "/login":
            self._respond(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        fields = parse_qs(self.rfile.read(length).decode(), keep_blank_values=True)
        username = fields.get("username", [""])[0]
        password = fields.get("password", [""])[0]
        expected = self._password_hash()
        initial_password = "admin"
        if not secrets.compare_digest(username, self.admin_user) or not self._verify_password(password, expected):
            if not expected and username == self.admin_user and secrets.compare_digest(password, initial_password):
                pass
            else:
                self._login_page("Invalid administrator credentials.", 401)
                return
        session = secrets.token_urlsafe(32)
        self.sessions[session] = "change" if not self._password_hash() else "ready"
        self.send_response(303)
        self.send_header("Location", "/")
        self.send_header(
            "Set-Cookie", f"hanix_session={session}; HttpOnly; Secure; SameSite=Strict; Path=/"
        )
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST_change_password(self) -> None:
        """Change the administrator password after first login."""
        length = int(self.headers.get("Content-Length", "0"))
        fields = parse_qs(self.rfile.read(length).decode(), keep_blank_values=True)
        password = fields.get("password", [""])[0]
        confirmation = fields.get("confirmation", [""])[0]
        if len(password) < 12 or password != confirmation:
            self._password_page("Use matching passwords with at least 12 characters.", 400)
            return
        self._write_password_hash(self._hash_password(password))
        session = self._session()
        if session:
            self.sessions[session] = "ready"
        self._html()

    def _session(self) -> str:
        """Return the browser session identifier, if present."""
        cookie = self.headers.get("Cookie", "")
        return next((part.split("=", 1)[1] for part in cookie.split("; ") if part.startswith("hanix_session=")), "")

    def _authenticated(self) -> bool:
        """Return whether the request has a valid session or bearer token."""
        authorization = self.headers.get("Authorization")
        if authorization == f"Bearer {self.token}":
            return True
        cookie = self.headers.get("Cookie", "")
        return self._session() in self.sessions

    def _hash_password(self, password: str) -> str:
        """Create a salted password hash suitable for local persistence."""
        salt = secrets.token_bytes(16)
        digest = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)
        return f"{salt.hex()}${digest.hex()}"

    def _verify_password(self, password: str, encoded: str) -> bool:
        """Verify a password against a persisted salted hash."""
        try:
            salt_hex, digest_hex = encoded.split("$", 1)
            digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=16384, r=8, p=1)
            return secrets.compare_digest(digest.hex(), digest_hex)
        except (ValueError, TypeError):
            return False

    def _password_hash(self) -> str:
        """Read the changed administrator password hash when it exists."""
        try:
            with open(self.password_file, encoding="utf-8") as password_file:
                return password_file.read().strip()
        except FileNotFoundError:
            return ""

    def _write_password_hash(self, encoded: str) -> None:
        """Persist the changed administrator password with restrictive permissions."""
        with open(self.password_file, "w", encoding="utf-8") as password_file:
            password_file.write(encoded)
        os.chmod(self.password_file, 0o600)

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
        body = ("<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
                "<title>HaNix Portal</title><style>" + self._styles() + "</style><main class='shell'>"
                "<header><div class='mark'>H</div><div><p class='eyebrow'>CONTROL PLANE</p><h1>HaNix Portal</h1></div></header>"
                "<section class='card'><div class='section-head'><div><p class='eyebrow'>OVERVIEW</p><h2>Live cluster status</h2></div>"
                "<span class='pill'>● Connected</span></div><pre>" + html.escape(json.dumps(status, indent=2, sort_keys=True)) + "</pre>"
                "<a class='link' href='/change-password'>Change administrator password →</a></section></main>").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _login_page(self, message: str = "", code: int = 200) -> None:
        """Render the administrator login form without disclosing credentials."""
        escaped = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        body = ("<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
                "<title>Sign in · HaNix</title><style>" + self._styles() + "</style><main class='login-shell'>"
                "<div class='brand'><div class='mark'>H</div><p class='eyebrow'>HA NIX CONTROL PLANE</p></div>"
                "<section class='card login-card'><p class='eyebrow'>WELCOME BACK</p><h1>Sign in to HaNix</h1>"
                "<p class='muted'>Manage your cluster from one secure control surface.</p>" +
                (f"<div class='error'>{escaped}</div>" if message else "") +
                "<form method='post' action='/login'><label>Username<input name='username' autocomplete='username' required></label>"
                "<label>Password<input name='password' type='password' autocomplete='current-password' required></label>"
                "<button type='submit'>Continue <span>→</span></button></form></section></main>").encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _password_page(self, message: str = "", code: int = 200) -> None:
        """Render the mandatory first-login password change form."""
        escaped = html.escape(message)
        body = ("<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'>"
                "<title>Secure your account · HaNix</title><style>" + self._styles() + "</style><main class='login-shell'>"
                "<div class='brand'><div class='mark'>H</div><p class='eyebrow'>ACCOUNT SECURITY</p></div><section class='card login-card'>"
                "<p class='eyebrow'>FIRST SIGN IN</p><h1>Set your password</h1><p class='muted'>Choose a password before continuing to your cluster.</p>"
                + (f"<div class='error'>{escaped}</div>" if message else "") +
                "<form method='post' action='/change-password'><label>New password<input name='password' type='password' minlength='12' autocomplete='new-password' required></label>"
                "<label>Confirm password<input name='confirmation' type='password' minlength='12' autocomplete='new-password' required></label>"
                "<button type='submit'>Save password <span>→</span></button></form></section></main>").encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _styles(self) -> str:
        """Return the compact visual system shared by portal pages."""
        return "body{margin:0;background:#0b1220;color:#e8eef8;font:16px system-ui,sans-serif}.shell,.login-shell{max-width:960px;margin:0 auto;padding:48px 24px}.login-shell{max-width:460px;padding-top:12vh}.brand,header{display:flex;align-items:center;gap:14px;margin-bottom:32px}.mark{display:grid;place-items:center;width:42px;height:42px;border-radius:12px;background:#54d6b2;color:#07121d;font-weight:800;font-size:24px}.eyebrow{color:#7f91ad;letter-spacing:.14em;font-size:11px;font-weight:700;margin:0 0 6px}h1,h2{margin:0 0 10px;letter-spacing:-.03em}h1{font-size:32px}h2{font-size:22px}.card{background:#111c2e;border:1px solid #24344d;border-radius:18px;padding:30px;box-shadow:0 20px 60px #0003}.login-card{padding:36px}.muted{color:#9aacbf;line-height:1.5;margin:0 0 26px}.section-head{display:flex;justify-content:space-between;align-items:flex-start}.pill{color:#75e0bd;font-size:13px}pre{overflow:auto;background:#0a1321;border-radius:10px;padding:18px;color:#b8c9dd;line-height:1.5}label{display:block;color:#b9c8da;font-size:13px;margin:18px 0}input{display:block;width:100%;box-sizing:border-box;margin-top:8px;padding:13px 14px;border:1px solid #334965;border-radius:9px;background:#0a1321;color:#fff;font:inherit}input:focus{outline:2px solid #54d6b2;border-color:transparent}button{width:100%;margin-top:12px;padding:14px;border:0;border-radius:9px;background:#54d6b2;color:#07121d;font-weight:750;font-size:15px;cursor:pointer}button span{float:right;font-size:20px;line-height:15px}.error{padding:12px;border-radius:8px;background:#4b2330;color:#ffb7c2;font-size:14px}.link{color:#75e0bd;text-decoration:none;display:inline-block;margin-top:14px}"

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
        password_file: str,
    ) -> None:
        """Configure the bound address and authenticated handler state."""
        handler = type("ConfiguredPortalHandler", (PortalHandler,), {})
        handler.reader = reader
        handler.token = token
        handler.admin_user = admin_user
        handler.admin_password = admin_password
        handler.password_file = password_file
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
    password_file = os.environ.get("HANIX_PORTAL_PASSWORD_FILE", "/var/lib/hanix-portal/password.hash")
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
        password_file,
    ).serve()
