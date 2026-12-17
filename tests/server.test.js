import { expect, test } from "bun:test";
import { createServer } from "../server/server.js";

test("serves health and portal shell", async () => {
  process.env.HANIX_PORTAL_PORT = "0";
  const server = await createServer();
  try {
    expect((await fetch(`http://localhost:${server.port}/health`)).status).toBe(200);
    expect((await fetch(`http://localhost:${server.port}/api/status`)).status).toBe(401);
  } finally {
    server.stop();
  }
});

test("bootstraps admin and requires password change", async () => {
  process.env.HANIX_PORTAL_PORT = "0";
  process.env.HANIX_PORTAL_BOOTSTRAP = "true";
  const server = await createServer();
  try {
    const response = await fetch(`http://localhost:${server.port}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "admin", password: "admin" }) });
    expect(response.status).toBe(200);
    expect((await response.json()).mustChange).toBe(true);
    const cookie = response.headers.get("set-cookie").split(";", 1)[0];
    const users = await fetch(`http://localhost:${server.port}/api/admin/users`, { headers: { cookie } });
    expect(users.status).toBe(403);
  } finally {
    server.stop();
    delete process.env.HANIX_PORTAL_BOOTSTRAP;
  }
});
