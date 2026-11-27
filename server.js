"use strict";
// LEDGER — the agent that keeps receipts on you.
// Zero-dependency Node HTTP service. Runs identically on a laptop and on a
// Fly.io Sprite (registered as a Sprite service on its HTTP port; the Sprite
// sleeps when idle and wakes on the next request).
const http = require("http");
const store = require("./store");
const agent = require("./agent");

const PORT = Number(process.env.PORT || 8080);

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page() {
  const score = store.getScore();
  const open = store.listCommitments("open");
  const resolved = store.listCommitments("resolved").slice(0, 20);
  const cred = score.credibility === null ? "—" : `${score.credibility}%`;
  const row = (c) => `
    <tr class="${c.status !== "open" ? "resolved" : ""} ${c.overdue ? "overdue" : ""}">
      <td class="stamp ${c.status}">${c.status === "open" ? (c.overdue ? "OVERDUE" : "OPEN") : c.status.toUpperCase()}</td>
      <td>${esc(c.text)}<div class="meta">written ${esc(c.createdAt.slice(0, 10))}${c.due ? ` · due ${esc(c.due.slice(0, 10))}` : ""}${c.resolvedAt ? ` · stamped ${esc(c.resolvedAt.slice(0, 10))}` : ""}</div></td>
      <td class="actions">${c.status === "open" ? `<button onclick="resolve('${c.id}','kept')">Done</button> <button onclick="resolve('${c.id}','broken')">Missed</button>` : ""}</td>
    </tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>LEDGER — the agent that keeps receipts on you</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; background: #f6f1e7; color: #1d1a14; margin: 0; }
  main { max-width: 760px; margin: 0 auto; padding: 32px 18px 60px; }
  h1 { letter-spacing: .35em; text-align: center; margin: 8px 0 2px; }
  .tag { text-align: center; font-style: italic; color: #6b5f45; margin-bottom: 24px; }
  .score { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; margin-bottom: 22px; }
  .card { border: 2px solid #1d1a14; padding: 10px 18px; text-align: center; background: #fffdf6; min-width: 96px; }
  .card .n { font-size: 28px; font-weight: bold; }
  .card .l { font-size: 11px; letter-spacing: .15em; text-transform: uppercase; color: #6b5f45; }
  table { width: 100%; border-collapse: collapse; background: #fffdf6; }
  td { border-top: 1px solid #d8cfb8; padding: 10px; vertical-align: top; }
  .stamp { font-weight: bold; letter-spacing: .1em; font-size: 12px; white-space: nowrap; }
  .stamp.kept { color: #1e6b2e; } .stamp.broken { color: #a31616; } .overdue .stamp { color: #a31616; }
  .meta { font-size: 12px; color: #6b5f45; margin-top: 2px; }
  .resolved td { opacity: .75; }
  button { font-family: inherit; border: 1.5px solid #1d1a14; background: #f6f1e7; padding: 3px 10px; cursor: pointer; }
  button:hover { background: #1d1a14; color: #f6f1e7; }
  #chat { border: 2px solid #1d1a14; background: #fffdf6; padding: 14px; margin-top: 24px; }
  #log { max-height: 260px; overflow-y: auto; font-size: 15px; }
  #log p { margin: 6px 0; } #log .clerk { font-style: italic; }
  #ask { display: flex; gap: 8px; margin-top: 10px; }
  #msg { flex: 1; font-family: inherit; font-size: 15px; padding: 8px; border: 1.5px solid #1d1a14; }
  footer { text-align: center; color: #6b5f45; font-size: 12px; margin-top: 26px; }
</style></head><body><main>
  <h1>LEDGER</h1>
  <div class="tag">Your memory is negotiable. Its isn't.</div>
  <div class="score">
    <div class="card"><div class="n">${cred}</div><div class="l">Credibility</div></div>
    <div class="card"><div class="n">${score.kept}</div><div class="l">Kept</div></div>
    <div class="card"><div class="n">${score.broken}</div><div class="l">Broken</div></div>
    <div class="card"><div class="n">${score.open}</div><div class="l">Open</div></div>
    <div class="card"><div class="n">${score.overdue}</div><div class="l">Overdue</div></div>
    <div class="card"><div class="n">${score.streak}</div><div class="l">Streak</div></div>
  </div>
  <table>
    ${open.map(row).join("")}
    ${resolved.map(row).join("")}
    ${!open.length && !resolved.length ? '<tr><td>A clean page. State a commitment below and spoil it.</td></tr>' : ""}
  </table>
  <div id="chat">
    <div id="log"><p class="clerk">The Clerk: State a commitment and I shall write it in ink. There is no eraser in this office.</p></div>
    <form id="ask"><input id="msg" autocomplete="off" placeholder="e.g. I will finish the race report by Sunday"><button type="submit">Enter</button></form>
  </div>
  <footer>LEDGER lives on a Fly.io Sprite · thinks through a Sprites connector (zero keys on the box) · <a href="/connected">connector status</a></footer>
<script>
  const log = document.getElementById('log');
  function add(cls, text) { const p = document.createElement('p'); if (cls) p.className = cls; p.textContent = text; log.appendChild(p); log.scrollTop = log.scrollHeight; }
  document.getElementById('ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('msg'); const text = input.value.trim(); if (!text) return;
    input.value = ''; add('', 'You: ' + text);
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
    const data = await res.json();
    add('clerk', 'The Clerk: ' + data.reply);
    setTimeout(() => location.reload(), 1200);
  });
  async function resolve(id, outcome) {
    await fetch('/api/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, outcome }) });
    location.reload();
  }
</script>
</main></body></html>`;
}

async function connectedPage(json) {
  const conns = await agent.connectorStatus();
  const endpoint = await agent.pickChatEndpoint().catch(() => null);
  const payload = { connectors: conns, chatEndpoint: endpoint ? { via: endpoint.via, name: endpoint.name } : null };
  if (json) return { type: "application/json", body: JSON.stringify(payload, null, 2) };
  const rows = conns.length
    ? conns.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.provider || "")}</td><td>${esc(c.gateway_base_url || "")}</td></tr>`).join("")
    : '<tr><td colspan="3">No gateway connectors discovered from inside this machine. (Expected off-Sprite; on a Sprite this lists the org\'s connectors.)</td></tr>';
  return {
    type: "text/html",
    body: `<!doctype html><html><head><meta charset="utf-8"><title>LEDGER — connectors</title></head><body style="font-family:Georgia,serif;background:#f6f1e7;color:#1d1a14;padding:32px;">
    <h2>Sprites connectors discovered at runtime</h2>
    <p>Zero-key proof: this page is rendered by the agent itself, from <code>GET https://api.sprites.dev/v1/gateway/list</code>. The Sprite holds no provider credentials.</p>
    <table border="1" cellpadding="8" style="border-collapse:collapse;background:#fffdf6;">${rows}</table>
    <p>Chat brain in use: ${endpoint ? `${esc(endpoint.via)} — ${esc(endpoint.name)}` : "built-in Clerk parser (no model attached)"}</p>
    <p><a href="/">← back to the ledger</a></p></body></html>`,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 100_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end(page());
    }
    if (req.method === "GET" && url.pathname === "/connected") {
      const out = await connectedPage(url.searchParams.get("format") === "json");
      res.writeHead(200, { "Content-Type": out.type });
      return res.end(out.body);
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ score: store.getScore(), commitments: store.listCommitments("all"), facts: store.listFacts() }));
    }
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readBody(req);
      if (!body.message || typeof body.message !== "string") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "message required" }));
      }
      const result = await agent.chat(body.message.slice(0, 2000));
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(result));
    }
    if (req.method === "POST" && url.pathname === "/api/resolve") {
      const body = await readBody(req);
      const result = store.resolveCommitment(body.id, body.outcome === "kept" ? "kept" : "broken");
      res.writeHead(result.error ? 400 : 200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(result));
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("Not in the ledger.");
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ error: String(err.message || err) }));
  }
});

server.listen(PORT, () => {
  console.log(`LEDGER is open for business on port ${PORT}`);
});
