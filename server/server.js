/** Serve the portal shell and authenticated cluster snapshot API. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { IdentityStore } from "./auth.js";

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
export async function createServer() {
  const identity = new IdentityStore(process.env.HANIX_PORTAL_DB ?? ":memory:");
  await identity.bootstrap();
  return Bun.serve({
    hostname: process.env.HANIX_PORTAL_HOST ?? "127.0.0.1",
    port: Number(process.env.HANIX_PORTAL_PORT ?? 8080),
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return Response.json({ status: "ok" });
      if (url.pathname === "/api/login" && request.method === "POST") {
        const credentials = await request.json();
        const result = await identity.login(credentials.username, credentials.password);
        if (!result) return Response.json({ error: "invalid credentials" }, { status: 401 });
        return Response.json(result, { headers: { "set-cookie": `hanix_session=${result.token}; HttpOnly; SameSite=Strict; Secure; Path=/` } });
      }
      if (url.pathname === "/api/me") {
        const session = identity.session(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
        return session ? Response.json({ username: session.username, role: session.role, mustChange: Boolean(session.must_change) }) : Response.json({ error: "authentication required" }, { status: 401 });
      }
      if (url.pathname === "/api/password" && request.method === "POST") {
        const token = request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1];
        const body = await request.json();
        return (await identity.changePassword(token, body.password)) ? Response.json({ status: "ok" }) : Response.json({ error: "password must be at least 12 characters" }, { status: 400 });
      }
      if (url.pathname === "/api/logout" && request.method === "POST") {
        identity.logout(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
        return Response.json({ status: "ok" }, { headers: { "set-cookie": "hanix_session=; Max-Age=0; HttpOnly; SameSite=Strict; Secure; Path=/" } });
      }
      if (url.pathname === "/api/status") {
        const session = identity.session(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(await snapshot());
      }
      const asset = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      try {
        const file = await readFile(join(root.pathname, asset));
        const type = asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "text/html";
        return new Response(file, { headers: { "content-type": type } });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    },
  });
}

if (import.meta.main) await createServer();
