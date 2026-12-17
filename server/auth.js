import { Database } from "bun:sqlite";

/** Provide durable local users, sessions and one-time bootstrap state. */
export class IdentityStore {
  constructor(path = process.env.HANIX_PORTAL_DB ?? "/var/lib/hanix-portal/portal.db") {
    this.database = new Database(path, { create: true });
    this.database.run("PRAGMA journal_mode = WAL");
    this.database.run("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1)");
    this.database.run("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)");
    this.database.run("CREATE TABLE IF NOT EXISTS groups (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, role TEXT NOT NULL DEFAULT 'viewer')");
    this.database.run("CREATE TABLE IF NOT EXISTS apps (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, description TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'external', enabled INTEGER NOT NULL DEFAULT 1)");
  }

  /** Create the isolated-install administrator exactly once when enabled. */
  async bootstrap() {
    if (this.database.query("SELECT 1 FROM users LIMIT 1").get()) return;
    if (process.env.HANIX_PORTAL_BOOTSTRAP !== "true") return;
    const hash = await Bun.password.hash("admin", { algorithm: "argon2id" });
    this.database.query("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'administrator')").run("admin", hash);
  }

  /** Authenticate a native user and return a short-lived session token. */
  async login(username, password) {
    const user = this.database.query("SELECT * FROM users WHERE username = ? AND enabled = 1").get(username);
    if (!user || !(await Bun.password.verify(password, user.password_hash))) return null;
    const token = crypto.randomUUID();
    this.database.query("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token, user.id, Date.now() + 8 * 60 * 60 * 1000);
    return { token, mustChange: Boolean(user.must_change), username: user.username, role: user.role };
  }

  /** Resolve a non-revoked, unexpired session token. */
  session(token) {
    if (!token) return null;
    return this.database.query("SELECT users.username, users.role, users.must_change FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token = ? AND sessions.revoked = 0 AND sessions.expires_at > ? AND users.enabled = 1").get(token, Date.now()) ?? null;
  }

  /** Replace the initial password and consume the mandatory-change state. */
  async changePassword(token, password) {
    const current = this.database.query("SELECT user_id FROM sessions WHERE token = ? AND revoked = 0").get(token);
    if (!current || password.length < 12) return false;
    const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
    this.database.query("UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?").run(hash, current.user_id);
    return true;
  }

  /** Revoke one browser session immediately. */
  logout(token) {
    if (token) this.database.query("UPDATE sessions SET revoked = 1 WHERE token = ?").run(token);
  }

  /** Return the application directory visible to an authenticated user. */
  apps() {
    return this.database.query("SELECT id, name, description, url, mode, enabled FROM apps WHERE enabled = 1 ORDER BY name").all();
  }

  /** Return administrator records without password or session material. */
  users() {
    return this.database.query("SELECT id, username, role, enabled, must_change AS mustChange FROM users ORDER BY username").all();
  }

  /** Add one validated application directory record. */
  addApp(app) {
    const parsed = new URL(app.url);
    if (!/^https?:$/.test(parsed.protocol) || !app.name?.trim()) throw new Error("application URL and name are required");
    this.database.query("INSERT INTO apps (name, description, url, mode) VALUES (?, ?, ?, ?)").run(app.name.trim(), app.description ?? "", parsed.toString(), app.mode === "embedded" ? "embedded" : "external");
  }
}
