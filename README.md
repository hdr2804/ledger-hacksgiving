# LEDGER — the agent that keeps receipts on you

> Your memory is negotiable. Its isn't.

**LEDGER** is a personal accountability agent that lives on a [Fly.io Sprite](https://fly.io/sprites).
You tell it your commitments; it writes them **in ink** — no edit, no delete — and stamps each one
`KEPT` or `BROKEN` when the deadline passes. Your **Credibility Score** is permanent and public on
the agent's own page. It also remembers facts about you and recalls them on demand.

Built for **Hacksgiving 2026** (Fly.io): *a personal agent that runs on a Sprite and uses at least
one Sprites connector.*

## Hacksgiving checklist

- **Runs on a Sprite.** A zero-dependency Node.js service registered as a Sprite service on its
  HTTP port. The Sprite sleeps when nobody is home (the bill goes to ~zero) and wakes on the next
  request to its `https://<name>.sprites.app` URL. The ledger itself is one JSON file on the
  Sprite's persistent disk, so Sprite checkpoints back up the whole book at once.
- **Uses Sprites connectors — zero keys on the box.** The agent's brain is reached through the
  Sprites gateway: at runtime it discovers connectors via
  `GET https://api.sprites.dev/v1/gateway/list` and calls the chat connector's
  `gateway_base_url`. The provider credential lives in the organization, never on the Sprite.
  - **OpenRouter** (managed connector) — chat completions + tool calling. Access policy: Sprites
    named `ledger-*`, path `/v1/chat/completions` only.
  - **Pinecone** (optional, wired) — semantic recall over past commitments; the agent degrades to
    local token-overlap recall when it isn't attached.
  - Proof page: **`/connected`** renders, live from inside the Sprite, which connectors were
    discovered and which brain is in use (`/connected?format=json` for machines).
- **Built during Hacksgiving week** (Nov 23–29, 2026).

## Fallbacks (the demo never dies)

1. Sprites gateway connector (zero-key) →
2. `LEDGER_LLM_BASE_URL` / `LEDGER_LLM_API_KEY` / `LEDGER_LLM_MODEL` env (any OpenAI-compatible
   endpoint, for local dev) →
3. The built-in **Clerk parser**: deterministic regex intents that can still write commitments,
   stamp outcomes, file facts, recall, and read the score with no model at all.
   The Done/Missed buttons on the page never go through the model in the first place.

## Run it locally

```bash
npm test          # smoke test: stub model + parser fallback + score math
npm start         # http://localhost:8080 (PORT env to change)
```

Optional local model:

```bash
LEDGER_LLM_BASE_URL=https://openrouter.ai/api/v1 \
LEDGER_LLM_API_KEY=sk-... \
LEDGER_LLM_MODEL=openai/gpt-4o-mini \
npm start
```

## Deploy to a Sprite

```bash
# 1. Install the Sprites CLI and log in (see https://fly.io/sprites)
# 2. Create the Sprite (name matters: the connector policy admits ledger-*)
sprite create ledger-clerk

# 3. Copy the code in and register the service
sprite exec ledger-clerk -- mkdir -p /home/sprite/ledger
# (copy server.js, agent.js, store.js, package.json into /home/sprite/ledger —
#  e.g. with sprite exec + your preferred file transfer)
sprite exec ledger-clerk --dir /home/sprite/ledger -- npm install --omit=dev  # no deps, instant
sprite-env services create ledger --http-port 8080 \
  --command "node /home/sprite/ledger/server.js" --start
```

Then, in the Fly.io dashboard: **Organization → Connectors → Add connection → OpenRouter**
(managed, one click), open the connector's Access Configuration and allow Sprites with name
prefix `ledger-`, path `/v1/chat/completions`. Open `https://ledger-clerk.sprites.app/connected`
to verify the agent can see its brain. That's it — the Sprite holds no keys.

## Configuration

| Env | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `LEDGER_DATA_DIR` | `./data` | Where the ledger file lives (put it on persistent disk) |
| `LEDGER_LLM_MODEL` | `openai/gpt-4o-mini` | Model id sent to the chat endpoint |
| `LEDGER_LLM_BASE_URL` | — | Env-model override (skips gateway discovery) |
| `LEDGER_LLM_API_KEY` | — | Key for the env-model override only |
| `LEDGER_CONNECTOR` | — | Substring to prefer a specific discovered connector |
| `LEDGER_DAILY_CALLS` | `200` | Daily model-call budget for the tool loop |

## API

- `GET /` — the ledger page (score, open + settled entries, chat)
- `POST /api/chat` `{ "message": "..." }` — talk to the Clerk
- `POST /api/resolve` `{ "id": "c_...", "outcome": "kept" | "broken" }` — stamp an entry
- `GET /api/state` — score + commitments + facts as JSON
- `GET /connected` — runtime connector discovery (HTML or `?format=json`)

## License

MIT
