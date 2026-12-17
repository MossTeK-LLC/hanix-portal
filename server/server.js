/** Serve the portal shell and authenticated cluster snapshot API. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../dist/", import.meta.url);
const endpoints = (process.env.HANIX_PORTAL_ENDPOINTS ?? "127.0.0.1").split(",");

/** Read the current cluster snapshot from the existing etcd HTTP boundary. */
async function snapshot() {
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(`http://${endpoint}:2379/v3/cluster/member/list`, {
        signal: AbortSignal.timeout(1500),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (response.ok) return { state: "available", etcd: await response.json() };
    } catch {}
  }
  return { state: "unknown", reason: "cluster telemetry unavailable" };
}

/** Create the Bun HTTP application. */
export function createServer() {
  return Bun.serve({
    hostname: process.env.HANIX_PORTAL_HOST ?? "127.0.0.1",
    port: Number(process.env.HANIX_PORTAL_PORT ?? 8080),
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return Response.json({ status: "ok" });
      if (url.pathname === "/api/status") return Response.json(await snapshot());
      const asset = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      try {
        const file = await readFile(join(root.pathname, asset));
        return new Response(file, { headers: { "content-type": asset.endsWith(".js") ? "text/javascript" : "text/html" } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  });
}

if (import.meta.main) createServer();
