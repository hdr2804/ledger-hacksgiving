"use strict";
// Smoke test: stub OpenAI-compatible model + the real LEDGER server.
// Proves (1) the model tool-loop path, (2) resolve/score math, (3) the
// zero-model Clerk parser fallback.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const LEDGER_PORT = 18098;
const STUB_PORT = 18099;
const BASE = `http://127.0.0.1:${LEDGER_PORT}`;

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures += 1;
    console.log(`FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function waitUp(url, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function post(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

// --- stub model: first turn -> add_commitment tool call; after tool result -> final text
const http = require("http");
const stub = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    const body = JSON.parse(data || "{}");
    const msgs = body.messages || [];
    const last = msgs[msgs.length - 1] || {};
    res.writeHead(200, { "Content-Type": "application/json" });
    if (last.role === "tool") {
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Written in ink (via the stub model). Entry recorded." } }] }));
    } else {
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "add_commitment",
                      arguments: JSON.stringify({ text: "water the plants", due: "2026-11-29T00:00:00.000Z" }),
                    },
                  },
                ],
              },
            },
          ],
        })
      );
    }
  });
});

function startLedger(env) {
  return spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: { ...process.env, PORT: String(LEDGER_PORT), ...env },
    stdio: "ignore",
  });
}

(async () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-a-"));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-b-"));
  await new Promise((r) => stub.listen(STUB_PORT, r));

  // Phase 1: model path
  let srv = startLedger({
    LEDGER_DATA_DIR: dir1,
    LEDGER_LLM_BASE_URL: `http://127.0.0.1:${STUB_PORT}/v1`,
    LEDGER_LLM_MODEL: "stub-model",
  });
  try {
    check("server up (model phase)", await waitUp(`${BASE}/api/state`));
    const chat = await post(`${BASE}/api/chat`, { message: "I will water the plants by Friday" });
    check("chat reply via env model", chat.json.via === "env", JSON.stringify(chat.json));
    check("chat reply text from stub", /Written in ink/.test(chat.json.reply || ""), chat.json.reply);
    const st = await (await fetch(`${BASE}/api/state`)).json();
    check("one open commitment", st.commitments.length === 1 && st.commitments[0].status === "open", JSON.stringify(st.commitments));
    const id = st.commitments[0] && st.commitments[0].id;
    const res1 = await post(`${BASE}/api/resolve`, { id, outcome: "kept" });
    check("resolve kept -> credibility 100", res1.json.score && res1.json.score.credibility === 100 && res1.json.score.kept === 1, JSON.stringify(res1.json));
    const res2 = await post(`${BASE}/api/resolve`, { id, outcome: "broken" });
    check("double resolve refused (ink is permanent)", res2.status === 400, `status ${res2.status}`);
  } finally {
    srv.kill();
  }

  // Phase 2: zero-model Clerk parser fallback
  srv = startLedger({ LEDGER_DATA_DIR: dir2, LEDGER_LLM_BASE_URL: "", LEDGER_LLM_API_KEY: "" });
  try {
    check("server up (parser phase)", await waitUp(`${BASE}/api/state`));
    const chat = await post(`${BASE}/api/chat`, { message: "I will read 10 pages tomorrow" });
    check("parser via", chat.json.via === "clerk-parser", JSON.stringify(chat.json));
    check("parser wrote it in ink", /Written in ink/.test(chat.json.reply || ""), chat.json.reply);
    const st = await (await fetch(`${BASE}/api/state`)).json();
    check("parser commitment stored with due date", st.commitments.length === 1 && !!st.commitments[0].due, JSON.stringify(st.commitments));
    const score = await post(`${BASE}/api/chat`, { message: "what is my score?" });
    check("parser score reply", /credibility/i.test(score.json.reply || ""), score.json.reply);
    const fact = await post(`${BASE}/api/chat`, { message: "remember: my dog is named Bolt" });
    check("parser fact filed", /Filed under facts/.test(fact.json.reply || ""), fact.json.reply);
    const recall = await post(`${BASE}/api/chat`, { message: "what is my dog named?" });
    check("parser recall finds Bolt", /Bolt/.test(recall.json.reply || ""), recall.json.reply);
  } finally {
    srv.kill();
  }

  stub.close();
  console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
