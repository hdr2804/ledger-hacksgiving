"use strict";
// LEDGER store — one JSON file on the Sprite's persistent disk.
// Deliberately boring: the ledger is a file, so Sprite checkpoints back it up whole.
const fs = require("fs");
const path = require("path");

const DATA_DIR = process.env.LEDGER_DATA_DIR || path.join(__dirname, "data");
const FILE = path.join(DATA_DIR, "ledger.json");

function emptyState() {
  return { commitments: [], facts: [], createdAt: new Date().toISOString() };
}

function load() {
  try {
    const raw = fs.readFileSync(FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.commitments) || !Array.isArray(parsed.facts)) {
      return emptyState();
    }
    return parsed;
  } catch {
    return emptyState();
  }
}

function save(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, FILE);
}

let state = load();
let seq = state.commitments.length + state.facts.length + 1;

function nextId(prefix) {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36)}`;
}

function addCommitment(text, dueIso) {
  const c = {
    id: nextId("c"),
    text: String(text).trim(),
    due: dueIso || null,
    status: "open", // open | kept | broken
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  };
  state.commitments.push(c);
  save(state);
  return c;
}

function resolveCommitment(id, outcome) {
  const c = state.commitments.find((x) => x.id === id);
  if (!c) return { error: `No commitment with id ${id}` };
  if (c.status !== "open") return { error: `Commitment ${id} is already ${c.status}; the ink has dried.` };
  c.status = outcome === "kept" ? "kept" : "broken";
  c.resolvedAt = new Date().toISOString();
  save(state);
  return { commitment: c, score: getScore() };
}

function listCommitments(filter) {
  const now = Date.now();
  return state.commitments
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .filter((c) => {
      if (filter === "open") return c.status === "open";
      if (filter === "resolved") return c.status !== "open";
      return true;
    })
    .map((c) => ({
      ...c,
      overdue: c.status === "open" && c.due ? new Date(c.due).getTime() < now : false,
    }));
}

function addFact(text) {
  const f = { id: nextId("f"), text: String(text).trim(), createdAt: new Date().toISOString() };
  state.facts.push(f);
  save(state);
  return f;
}

function listFacts() {
  return state.facts.slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// Tiny local similarity for recall when no semantic connector is attached:
// token-overlap (Jaccard) over the fact + commitment corpus.
function tokenize(s) {
  return new Set(String(s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2));
}

function recall(query, limit = 5) {
  const q = tokenize(query);
  const corpus = [
    ...state.facts.map((f) => ({ kind: "fact", text: f.text, createdAt: f.createdAt })),
    ...state.commitments.map((c) => ({
      kind: "commitment",
      text: `${c.text} [${c.status}${c.due ? `, due ${c.due}` : ""}]`,
      createdAt: c.createdAt,
    })),
  ];
  return corpus
    .map((item) => {
      const t = tokenize(item.text);
      let hit = 0;
      for (const w of q) if (t.has(w)) hit += 1;
      return { ...item, score: q.size ? hit / q.size : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function getScore() {
  const kept = state.commitments.filter((c) => c.status === "kept").length;
  const broken = state.commitments.filter((c) => c.status === "broken").length;
  const open = state.commitments.filter((c) => c.status === "open").length;
  const now = Date.now();
  const overdue = state.commitments.filter(
    (c) => c.status === "open" && c.due && new Date(c.due).getTime() < now
  ).length;
  const credibility = kept + broken === 0 ? null : Math.round((kept / (kept + broken)) * 100);
  // Streak: consecutive kept, counting back from the most recent resolution.
  let streak = 0;
  const resolved = state.commitments
    .filter((c) => c.status !== "open")
    .sort((a, b) => (a.resolvedAt < b.resolvedAt ? 1 : -1));
  for (const c of resolved) {
    if (c.status === "kept") streak += 1;
    else break;
  }
  return { kept, broken, open, overdue, credibility, streak, total: state.commitments.length };
}

module.exports = { addCommitment, resolveCommitment, listCommitments, addFact, listFacts, recall, getScore };
