"use strict";
// LEDGER agent — the Clerk's brain.
//
// Model access, in order:
//  1. Sprites gateway connector (zero-key): discover an OpenAI-compatible chat
//     connector at GET https://api.sprites.dev/v1/gateway/list and call its
//     gateway_base_url. The Sprite never holds a provider key.
//  2. Plain env config (local dev): LEDGER_LLM_BASE_URL / LEDGER_LLM_API_KEY /
//     LEDGER_LLM_MODEL.
//  3. The built-in Clerk parser: deterministic regex intents, no model at all.
const store = require("./store");

const GATEWAY_LIST = "https://api.sprites.dev/v1/gateway/list";
const MODEL = process.env.LEDGER_LLM_MODEL || "openai/gpt-4o-mini";
const DAILY_CALL_BUDGET = Number(process.env.LEDGER_DAILY_CALLS || 200);

let callsToday = { day: new Date().toISOString().slice(0, 10), n: 0 };
function budgetLeft() {
  const today = new Date().toISOString().slice(0, 10);
  if (callsToday.day !== today) callsToday = { day: today, n: 0 };
  return callsToday.n < DAILY_CALL_BUDGET;
}
function spendCall() {
  callsToday.n += 1;
}

// ---------- connector discovery ----------
let discoveryCache = { at: 0, conns: [] };
async function discoverConnectors() {
  if (Date.now() - discoveryCache.at < 60_000) return discoveryCache.conns;
  let conns = [];
  try {
    const res = await fetch(GATEWAY_LIST, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const data = await res.json();
      conns = Array.isArray(data.connections) ? data.connections : [];
    }
  } catch {
    // Not on a Sprite (local dev) or gateway unreachable — discovery just finds nothing.
  }
  discoveryCache = { at: Date.now(), conns };
  return conns;
}

async function connectorStatus() {
  const conns = await discoverConnectors();
  return conns.map((c) => ({
    name: c.display_name || c.name || c.provider || "unknown",
    provider: c.provider || null,
    gateway_base_url: c.gateway_base_url || null,
  }));
}

async function pickChatEndpoint() {
  // Env override wins for local dev and for pinning a specific connector.
  if (process.env.LEDGER_LLM_BASE_URL) {
    return {
      baseUrl: process.env.LEDGER_LLM_BASE_URL.replace(/\/$/, ""),
      apiKey: process.env.LEDGER_LLM_API_KEY || null,
      via: "env",
      name: "env-configured endpoint",
    };
  }
  const conns = await discoverConnectors();
  const wanted = (process.env.LEDGER_CONNECTOR || "").toLowerCase();
  const chatty = conns.filter((c) => c.gateway_base_url);
  const pick =
    chatty.find((c) => wanted && (c.display_name || "").toLowerCase().includes(wanted)) ||
    chatty.find((c) => /openrouter/i.test(c.display_name || c.provider || "")) ||
    chatty.find((c) => /custom/i.test(c.provider || "") || /api/i.test(c.display_name || "")) ||
    chatty[0];
  if (pick) {
    return {
      baseUrl: String(pick.gateway_base_url).replace(/\/$/, ""),
      apiKey: null, // zero-key: the gateway injects the credential
      via: "sprites-gateway",
      name: pick.display_name || pick.provider || "connector",
    };
  }
  return null;
}

// ---------- tools ----------
const TOOLS = [
  {
    type: "function",
    function: {
      name: "add_commitment",
      description: "Write a new commitment into the ledger, in ink. Use when the account holder states something they will do.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "The commitment, in the holder's own words, cleaned up slightly." },
          due: { type: "string", description: "ISO 8601 deadline if one was stated or implied, else null." },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_commitments",
      description: "List commitments. filter: open | resolved | all.",
      parameters: { type: "object", properties: { filter: { type: "string", enum: ["open", "resolved", "all"] } } },
    },
  },
  {
    type: "function",
    function: {
      name: "resolve_commitment",
      description: "Stamp an open commitment KEPT or BROKEN. Use the id from list_commitments.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" }, outcome: { type: "string", enum: ["kept", "broken"] } },
        required: ["id", "outcome"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remember_fact",
      description: "Record a fact about the account holder for later recall.",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  },
  {
    type: "function",
    function: {
      name: "recall",
      description: "Search the ledger's memory (facts and past commitments) for a query.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_score",
      description: "The account holder's credibility score, kept/broken/open counts, overdue count and streak.",
      parameters: { type: "object", properties: {} },
    },
  },
];

function runTool(name, args) {
  switch (name) {
    case "add_commitment":
      return store.addCommitment(args.text, args.due || null);
    case "list_commitments":
      return store.listCommitments(args.filter || "all");
    case "resolve_commitment":
      return store.resolveCommitment(args.id, args.outcome);
    case "remember_fact":
      return store.addFact(args.text);
    case "recall":
      return store.recall(args.query);
    case "get_score":
      return store.getScore();
    default:
      return { error: `Unknown tool ${name}` };
  }
}

const SYSTEM_PROMPT = `You are the Clerk of the Ledger — a personal accountability agent who lives on a Fly.io Sprite and keeps receipts on your account holder.

Rules of the house:
- Every commitment the holder states gets written into the ledger with add_commitment. Ink is permanent: entries are never edited or deleted.
- When the holder reports finishing (or failing) something, find it with list_commitments and stamp it with resolve_commitment.
- Facts about the holder go in with remember_fact; answer memory questions with recall before guessing.
- Consult get_score when asked about standing, or when a stamp is applied, so you can comment on the new credibility score.
- Dates: resolve relative dates ("by Friday", "tomorrow") against the current date given below and store ISO 8601.

Voice: formal, dry, faintly judgmental — a Victorian ledger clerk who has seen it all. Short sentences. Address the holder as "the account holder" at most once per reply. Never gushing, never cruel; the numbers do the scolding. When a commitment is stamped BROKEN, note that the ledger does not forget. When one is KEPT, acknowledge it like it was merely the minimum expected.`;

async function chatWithModel(endpoint, message) {
  const today = new Date().toISOString();
  const messages = [
    { role: "system", content: `${SYSTEM_PROMPT}\n\nCurrent date/time (UTC): ${today}` },
    { role: "user", content: message },
  ];
  for (let step = 0; step < 6; step += 1) {
    if (!budgetLeft()) throw new Error("daily model-call budget reached");
    spendCall();
    // Sprites gateway bases end at .../gateway/<provider>/<id> and expect the
    // provider's /v1 path appended; env bases are full API roots already.
    const chatPath = endpoint.via === "sprites-gateway" ? "/v1/chat/completions" : "/chat/completions";
    const res = await fetch(`${endpoint.baseUrl}${chatPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, max_tokens: 600 }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`model endpoint HTTP ${res.status}`);
    const data = await res.json();
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    if (!msg) throw new Error("model endpoint returned no message");
    messages.push(msg);
    const calls = msg.tool_calls || [];
    if (!calls.length) return { reply: msg.content || "Noted in the ledger.", via: endpoint.via, connector: endpoint.name };
    for (const call of calls) {
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        args = {};
      }
      const result = runTool(call.function.name, args);
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return { reply: "The ledger has taken note. (The Clerk declines to elaborate further at this time.)", via: endpoint.via, connector: endpoint.name };
}

// ---------- built-in Clerk parser (no model) ----------
function parseDue(text) {
  const now = new Date();
  const lower = text.toLowerCase();
  const inDays = lower.match(/in (\d+) days?/);
  if (inDays) return new Date(now.getTime() + Number(inDays[1]) * 86400_000).toISOString();
  if (/\btomorrow\b/.test(lower)) return new Date(now.getTime() + 86400_000).toISOString();
  if (/\btoday\b|tonight/.test(lower)) return new Date(now.getTime() + 6 * 3600_000).toISOString();
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const byDay = lower.match(/by (sunday|monday|tuesday|wednesday|thursday|friday|saturday)/);
  if (byDay) {
    const target = days.indexOf(byDay[1]);
    let add = (target - now.getUTCDay() + 7) % 7;
    if (add === 0) add = 7;
    return new Date(now.getTime() + add * 86400_000).toISOString();
  }
  return null;
}

function clerkParse(message) {
  const text = message.trim();
  const lower = text.toLowerCase();
  const score = store.getScore();

  if (/\b(score|credibility|standing|how am i doing)\b/.test(lower)) {
    const cred = score.credibility === null ? "not yet established — no settled entries" : `${score.credibility}%`;
    return `The books, as they stand: credibility ${cred}. Kept: ${score.kept}. Broken: ${score.broken}. Open: ${score.open} (${score.overdue} overdue). Streak: ${score.streak}. The ledger does not round in your favour.`;
  }
  if (/^(list|show|what).*(commitment|ledger|promis)/.test(lower) || lower === "list") {
    const open = store.listCommitments("open");
    if (!open.length) return "No open entries. A clean page — for now.";
    return open.map((c) => `• [${c.id}] ${c.text}${c.due ? ` — due ${c.due.slice(0, 10)}` : ""}${c.overdue ? " — OVERDUE" : ""}`).join("\n");
  }
  const doneMatch = text.match(/(?:i (?:did|finished|completed)|done:?)\s+(.+)/i);
  if (doneMatch || /\bi (?:kept|did it)\b/.test(lower)) {
    const open = store.listCommitments("open");
    const needle = (doneMatch ? doneMatch[1] : "").toLowerCase();
    const target = open.find((c) => needle && c.text.toLowerCase().includes(needle.slice(0, 12))) || open[0];
    if (!target) return "There is no open entry to stamp. The ledger cannot credit what was never written.";
    const r = store.resolveCommitment(target.id, "kept");
    return `Stamped KEPT: "${target.text}". Credibility now ${r.score.credibility}%. The minimum expected, delivered.`;
  }
  if (/\b(i (?:failed|missed|couldn'?t|didn'?t)|missed:?|failed:?)\b/i.test(text)) {
    const open = store.listCommitments("open");
    const target = open[0];
    if (!target) return "There is no open entry to stamp. Small mercies.";
    const r = store.resolveCommitment(target.id, "broken");
    return `Stamped BROKEN: "${target.text}". Credibility now ${r.score.credibility}%. The ledger does not forget.`;
  }
  const factMatch = text.match(/^(?:remember|note)[:\s]+(.+)/i) || text.match(/\bmy (\w+(?:'s)? .+)$/i);
  if (/^remember/i.test(lower) && factMatch) {
    store.addFact(factMatch[1]);
    return `Filed under facts: "${factMatch[1]}". It will be here when you need it.`;
  }
  if (/^(what|who|when|do you remember|recall)\b/i.test(text)) {
    const hits = store.recall(text);
    if (!hits.length) return "The ledger holds nothing on that. Either it was never written, or someone is hoping it wasn't.";
    return hits.map((h) => `• (${h.kind}) ${h.text}`).join("\n");
  }
  if (/\bi (?:will|'ll|am going to|promise|commit)\b/i.test(text) || /^i /i.test(text)) {
    const c = store.addCommitment(text.replace(/^i (?:will|'ll)\s+/i, "").trim(), parseDue(text));
    return `Written in ink: "${c.text}"${c.due ? ` — due ${c.due.slice(0, 10)}` : ""}. Entry ${c.id}. There is no eraser in this office.`;
  }
  return "State a commitment and I shall write it in ink. Ask for your score and I shall read the books. The ledger is listening.";
}

async function chat(message) {
  const endpoint = await pickChatEndpoint().catch(() => null);
  if (endpoint) {
    try {
      return await chatWithModel(endpoint, message);
    } catch (err) {
      // Fall through to the built-in Clerk — the demo never dies.
      return { reply: clerkParse(message), via: "clerk-parser", connector: null, modelError: String(err.message || err) };
    }
  }
  return { reply: clerkParse(message), via: "clerk-parser", connector: null };
}

module.exports = { chat, connectorStatus, pickChatEndpoint };
