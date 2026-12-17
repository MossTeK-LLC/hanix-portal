const app = document.querySelector("#app");

/** Render native sign-in before creating the authenticated shell. */
function renderLogin(message = "") {
  app.innerHTML = `<main class="login"><div class="login-card"><div class="brand"><span>H</span><strong>HaNix</strong></div><p class="eyebrow">CONTROL PLANE</p><h1>Sign in</h1><p class="muted">Use your HaNix administrator account.</p>${message ? `<p class="error">${message}</p>` : ""}<form id="login-form"><label>Username<input name="username" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button>Continue</button></form></div></main>`;
  document.querySelector("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const response = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
    if (!response.ok) return renderLogin("Invalid username or password.");
    startShell(await (await fetch("/api/me")).json());
  });
}

/** Render and activate the authenticated portal shell. */
function startShell(user) {
  app.innerHTML = `<aside class="sidebar"><div class="brand"><span>H</span><strong>HaNix</strong><button id="collapse" aria-label="Collapse sidebar">‹</button></div><nav><button class="active" data-view="home">⌂ <span>Home</span></button><button data-view="status">▦ <span>Cluster status</span></button>${user.role === "administrator" ? '<button data-view="admin">⚙ <span>Administration</span></button>' : ""}<div id="apps-nav"></div></nav><div class="account"><button id="theme" aria-label="Toggle theme">◐ <span>Theme</span></button><button id="profile" aria-label="Open profile">◯ <span>${user.username}</span></button><button id="logout" aria-label="Sign out">↪ <span>Sign out</span></button></div></aside><main class="workspace"><section id="view"></section><section id="apps" hidden></section></main>`;
  const view = document.querySelector("#view");
  const apps = document.querySelector("#apps");
  const frames = new Map();
  /** Render one shell view without navigating the document. */
  function render(name) {
    view.hidden = false;
    apps.hidden = true;
    view.innerHTML = name === "status" ? `<h1>Cluster status</h1><div class="card"><p class="eyebrow">LIVE TELEMETRY</p><h2>Cluster snapshot</h2><pre id="snapshot">Loading…</pre></div>` : name === "admin" ? `<h1>Administration</h1><div class="card"><p class="eyebrow">USER ADMINISTRATION</p><h2>Create user</h2><form id="user-form"><label>Username<input name="username" required></label><label>Temporary password<input name="password" type="password" minlength="12" required></label><label>Role<select name="role"><option>viewer</option><option>operator</option><option>administrator</option></select></label><button>Create user</button></form><p class="eyebrow">APPLICATION DIRECTORY</p><h2>Register application</h2><form id="app-form"><label>Name<input name="name" required></label><label>URL<input name="url" type="url" required></label><label>Mode<select name="mode"><option value="embedded">Embedded</option><option value="external">External link</option></select></label><button>Save application</button></form><p id="admin-feedback" class="muted"></p><h2>Access group</h2><form id="group-form"><label>Name<input name="name" required></label><label>Role<select name="role"><option>viewer</option><option>operator</option><option>administrator</option></select></label><button>Save group</button></form><h2>Users</h2><pre id="users">Loading…</pre><h2>Groups</h2><pre id="groups">Loading…</pre><h2>Applications</h2><pre id="apps">Loading…</pre><h2>Audit log</h2><pre id="audit">Loading…</pre></div>` : name === "profile" ? `<h1>Profile</h1><div class="card"><p class="eyebrow">PERSONAL SETTINGS</p><h2>Administrator</h2><p class="muted">Theme and navigation preferences are saved on this browser.</p></div>` : `<h1>Home</h1><p class="muted">Your authorized HaNix applications</p><div class="card"><p class="eyebrow">APPLICATIONS</p><p>No authorized applications are registered yet.</p></div>`;
    if (name === "status") refresh();
    if (name === "admin") loadAdmin();
  }

  /** Open an authorized application without remounting previously opened frames. */
  function openApp(application) {
    view.hidden = true;
    apps.hidden = false;
    let frame = frames.get(application.id);
    if (!frame) {
      frame = document.createElement("iframe");
      frame.src = application.url;
      frame.title = application.name;
      frame.className = "app-frame";
      frame.dataset.appId = application.id;
      frames.set(application.id, frame);
      apps.append(frame);
    }
    frames.forEach((item) => { item.hidden = item !== frame; });
  }
  /** Refresh the visible snapshot while preserving the current view. */
  async function refresh() {
    const response = await fetch("/api/status");
    document.querySelector("#snapshot").textContent = JSON.stringify(await response.json(), null, 2);
  }
  /** Load administrator records and application directory entries. */
  async function loadAdmin() {
    const [users, groups, apps, audit] = await Promise.all([fetch("/api/admin/users"), fetch("/api/admin/groups"), fetch("/api/apps"), fetch("/api/admin/audit")]);
    document.querySelector("#users").textContent = JSON.stringify(await users.json(), null, 2);
    document.querySelector("#groups").textContent = JSON.stringify(await groups.json(), null, 2);
    document.querySelector("#apps").textContent = JSON.stringify(await apps.json(), null, 2);
    document.querySelector("#audit").textContent = JSON.stringify(await audit.json(), null, 2);
    document.querySelector("#app-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = await fetch("/api/admin/apps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      document.querySelector("#admin-feedback").textContent = result.ok ? "Application saved." : (await result.json()).error;
      if (result.ok) loadAdmin();
    });
    document.querySelector("#group-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = await fetch("/api/admin/groups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      document.querySelector("#admin-feedback").textContent = result.ok ? "Group saved." : (await result.json()).error;
      if (result.ok) loadAdmin();
    });
    document.querySelector("#user-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const result = await fetch("/api/admin/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
      document.querySelector("#admin-feedback").textContent = result.ok ? "User saved." : (await result.json()).error;
      if (result.ok) loadAdmin();
    });
  }

  /** Populate the sidebar from the server-authorized application directory. */
  async function loadApps() {
    const response = await fetch("/api/apps");
    if (!response.ok) return;
    const directory = await response.json();
    const target = document.querySelector("#apps-nav");
    target.innerHTML = directory.length ? `<p class="nav-label">APPLICATIONS</p>` : "";
    directory.forEach((application) => {
      const button = document.createElement("button");
      button.innerHTML = `▣ <span>${application.name}</span>`;
      button.addEventListener("click", () => openApp(application));
      target.append(button);
    });
  }
  /** Persist and apply the compact sidebar preference. */
  function setCollapsed(collapsed) {
    document.body.classList.toggle("collapsed", collapsed);
    localStorage.setItem("hanix-sidebar-collapsed", String(collapsed));
    document.querySelector("#collapse").textContent = collapsed ? "›" : "‹";
  }
  /** Persist and apply the light or dark theme preference. */
  function setTheme(light) {
    document.body.classList.toggle("light", light);
    localStorage.setItem("hanix-theme", light ? "light" : "dark");
    document.querySelector("#theme").firstChild.textContent = light ? "☼ " : "◐ ";
  }
  document.querySelectorAll("nav button").forEach((button) => button.addEventListener("click", () => { document.querySelectorAll("nav button").forEach((item) => item.classList.toggle("active", item === button)); render(button.dataset.view); }));
  document.querySelector("#collapse").addEventListener("click", () => setCollapsed(!document.body.classList.contains("collapsed")));
  document.querySelector("#theme").addEventListener("click", () => setTheme(!document.body.classList.contains("light")));
  document.querySelector("#profile").addEventListener("click", () => render("profile"));
  document.querySelector("#logout").addEventListener("click", async () => { await fetch("/api/logout", { method: "POST" }); renderLogin(); });
  setCollapsed(localStorage.getItem("hanix-sidebar-collapsed") === "true");
  setTheme(localStorage.getItem("hanix-theme") === "light");
  render("home");
  loadApps();
}

/** Render mandatory first-login password setup. */
function renderPasswordChange() {
  app.innerHTML = `<main class="login"><div class="login-card"><div class="brand"><span>H</span><strong>HaNix</strong></div><p class="eyebrow">FIRST SIGN IN</p><h1>Set your password</h1><p class="muted">Choose at least 12 characters before continuing.</p><form id="password-form"><label>New password<input name="password" type="password" minlength="12" required></label><button>Save password</button></form></div></main>`;
  document.querySelector("#password-form").addEventListener("submit", async (event) => { event.preventDefault(); const password = new FormData(event.target).get("password"); const response = await fetch("/api/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) }); if (!response.ok) return alert("Password must be at least 12 characters."); startShell(await (await fetch("/api/me")).json()); });
}

fetch("/api/me").then(async (response) => { if (!response.ok) return renderLogin(); const user = await response.json(); if (user.mustChange) return renderPasswordChange(); startShell(user); });
