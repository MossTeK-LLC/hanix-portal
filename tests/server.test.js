import { expect, test } from "bun:test";
import { createServer } from "../server/server.js";

test("serves health and portal shell", async () => {
  process.env.HANIX_PORTAL_PORT = "0";
  const server = createServer();
  try {
    expect((await fetch(`http://localhost:${server.port}/health`)).status).toBe(200);
    expect((await fetch(`http://localhost:${server.port}/api/status`)).status).toBe(200);
  } finally {
    server.stop();
  }
});
