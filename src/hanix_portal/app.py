"""Small authenticated runtime status portal."""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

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
    """Serve authenticated HTML and JSON cluster status."""

    reader: ClusterReader
    token: str

    def do_GET(self) -> None:
        """Serve health, status, or the usable portal page."""
        if self.path == "/health":
            self._respond(200, {"status": "ok"})
            return
        if self.headers.get("Authorization") != f"Bearer {self.token}":
            self._respond(401, {"error": "authentication required"})
            return
        if self.path == "/api/status":
            self._respond(200, self.reader.status())
            return
        if self.path == "/" or self.path == "/index.html":
            self._html()
            return
        self._respond(404, {"error": "not found"})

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

    def log_message(self, format: str, *args: object) -> None:
        """Keep request logs concise and free of authorization headers."""


class PortalServer:
    """Run the portal HTTP server with injected status dependencies."""

    def __init__(self, host: str, port: int, reader: ClusterReader, token: str) -> None:
        """Configure the bound address and authenticated handler state."""
        handler = type("ConfiguredPortalHandler", (PortalHandler,), {})
        handler.reader = reader
        handler.token = token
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
    if not token:
        raise RuntimeError("HANIX_PORTAL_TOKEN is required")
    endpoints = tuple(arguments.endpoint or ["127.0.0.1"])
    PortalServer(arguments.host, arguments.port, ClusterReader(endpoints), token).serve()
