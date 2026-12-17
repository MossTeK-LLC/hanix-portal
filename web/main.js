const app = document.querySelector("#app");
app.innerHTML = `
  <aside class="sidebar"><div class="brand"><span>H</span><strong>HaNix</strong></div>
    <nav><button class="active" data-view="home">⌂ <span>Home</span></button><button data-view="status">▦ <span>Cluster status</span></button><button data-view="admin">⚙ <span>Administration</span></button></nav>
    <div class="account">◯ <span>Administrator</span></div>
  </aside><main class="workspace"><section id="view"></section></main>`;
const view = document.querySelector("#view");

/** Render the requested shell view without navigating the document. */
function render(name) {
  view.innerHTML = name === "status" ? `<h1>Cluster status</h1><div class="card"><p class="eyebrow">LIVE TELEMETRY</p><h2>Cluster snapshot</h2><pre id="snapshot">Loading…</pre></div>` : name === "admin" ? `<h1>Administration</h1><div class="card"><p class="eyebrow">ACCESS</p><h2>Administrative controls</h2><p>Identity, groups and applications are managed here.</p></div>` : `<h1>Home</h1><p class="muted">Your authorized HaNix applications</p><div class="tiles"><button class="tile">HaNix Portal <small>Healthy</small></button></div>`;
  if (name === "status") refresh();
}

/** Refresh the visible cluster snapshot while preserving the current view. */
async function refresh() {
  const response = await fetch("/api/status");
  document.querySelector("#snapshot").textContent = JSON.stringify(await response.json(), null, 2);
}

document.querySelectorAll("nav button").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll("nav button").forEach((item) => item.classList.toggle("active", item === button));
  render(button.dataset.view);
}));
render("home");
