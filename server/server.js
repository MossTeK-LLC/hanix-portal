/** Serve the portal shell and authenticated cluster snapshot API. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { IdentityStore } from "./auth.js";

const root = new URL("../dist/", import.meta.url);
const endpoints = (process.env.HANIX_PORTAL_ENDPOINTS ?? "127.0.0.1").split(",");
const history = [];

function record(snapshot) {
  history.push({ observedAt: new Date().toISOString(), state: snapshot.state, members: snapshot.etcd?.members?.length ?? 0 });
  if (history.length > 120) history.shift();
  return snapshot;
}

/** Read the current cluster snapshot from the existing etcd HTTP boundary. */
async function snapshot() {
  const nodes = endpoints.map((endpoint) => ({ endpoint, state: "unknown" }));
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(`http://${endpoint}:2379/v3/cluster/member/list`, {
        signal: AbortSignal.timeout(1500),
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (response.ok) {
        const etcd = await response.json();
        const members = etcd.members ?? [];
        const observed = members.flatMap((member) => [...(member.clientURLs ?? []), ...(member.peerURLs ?? [])]);
        const liveNodes = nodes.map((node) => ({ ...node, state: observed.some((url) => url.includes(node.endpoint)) ? "available" : node.state, source: observed.some((url) => url.includes(node.endpoint)) ? "etcd" : "unobserved" }));
        return record({ state: "available", nodes: liveNodes, etcd });
      }
    } catch {}
  }
  return record({ state: "unknown", nodes, reason: "cluster telemetry unavailable" });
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
      const origin = request.headers.get("origin");
      const protectedWrite = request.method !== "GET" && request.method !== "HEAD" && url.pathname !== "/api/login" && url.pathname !== "/health";
      if (protectedWrite && origin && origin !== url.origin) return Response.json({ error: "cross-origin request denied" }, { status: 403 });
      const session = identity.session(request.headers.get("cookie")?.match(/hanix_session=([^;]+)/)?.[1]);
      if (url.pathname === "/health") return Response.json({ status: "ok" });
      if (url.pathname === "/api/login" && request.method === "POST") {
        const credentials = await request.json();
        const result = await identity.login(credentials.username, credentials.password);
        if (!result) return Response.json({ error: "invalid credentials" }, { status: 401 });
        return Response.json(result, { headers: { "set-cookie": `hanix_session=${result.token}; HttpOnly; SameSite=Strict; Secure; Path=/` } });
      }
      if (url.pathname === "/api/me") {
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
      if (url.pathname === "/api/events") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        let timer;
        const stream = new ReadableStream({
          start(controller) {
            let closed = false;
            const send = async () => { if (closed) return; controller.enqueue(`event: snapshot\ndata: ${JSON.stringify({ ...(await snapshot()), observedAt: new Date().toISOString() })}\n\n`); };
            timer = setInterval(send, 3000);
            send();
          },
          cancel() { clearInterval(timer); },
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
      }
      if (url.pathname === "/api/status") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(await snapshot());
      }
      if (url.pathname === "/api/status/history" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(history.slice(-Math.min(Number(url.searchParams.get("limit") || 30), 120)));
      }
      if (url.pathname === "/api/apps" && request.method === "GET") {
        if (!session || session.must_change) return Response.json({ error: "authentication required" }, { status: 401 });
        return Response.json(identity.apps(session));
      }
      if (url.pathname === "/api/admin/users" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(identity.users());
      }
      if (url.pathname === "/api/admin/users" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.createUser(await request.json()); identity.audit(session.username, "user.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/users/") && request.method === "PATCH") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { identity.updateUser(Number(url.pathname.split("/").pop()), await request.json()); identity.audit(session.username, "user.update"); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.endsWith("/password") && url.pathname.startsWith("/api/admin/users/") && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { await identity.resetPassword(Number(url.pathname.split("/").at(-2)), (await request.json()).password); identity.audit(session.username, "user.password-reset"); return Response.json({ status: "reset" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/groups/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { const id = Number(url.pathname.split("/").pop()); if (request.method === "DELETE") identity.deleteGroup(id); else identity.updateGroup(id, await request.json()); identity.audit(session.username, `group.${request.method === "DELETE" ? "delete" : "update"}`); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/apps" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { identity.addApp(await request.json()); identity.audit(session.username, "application.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname.startsWith("/api/admin/apps/") && ["PATCH", "DELETE"].includes(request.method)) {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { const id = Number(url.pathname.split("/").pop()); if (request.method === "DELETE") identity.deleteApp(id); else identity.updateApp(id, await request.json()); identity.audit(session.username, `application.${request.method === "DELETE" ? "delete" : "update"}`); return Response.json({ status: "updated" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/groups" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(identity.groups());
      }
      if (url.pathname === "/api/admin/groups" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { identity.addGroup(await request.json()); identity.audit(session.username, "group.create"); return Response.json({ status: "created" }, { status: 201 }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
      }
      if (url.pathname === "/api/admin/audit" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(identity.auditLog());
      }
      if (url.pathname === "/api/admin/providers" && request.method === "GET") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json(identity.providers());
      }
      if (url.pathname === "/api/admin/providers" && request.method === "POST") {
        if (!session || session.role !== "administrator" || session.must_change) return Response.json({ error: "forbidden" }, { status: 403 });
        try { identity.saveProvider(await request.json()); identity.audit(session.username, "identity-provider.save"); return Response.json({ status: "saved" }); } catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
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
