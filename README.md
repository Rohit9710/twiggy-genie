# Twiggy Genie

Order food by saying what you want, from Twiggy's web chat or any MCP-capable assistant. Diet, allergen, budget and confirmation rules are enforced in server code.

**Live URL:** https://twiggy-genie-o1p2.onrender.com

## Test logins

Public demo accounts, created at startup (`SEED_DEMO=false` turns them off). Anyone can use them, so their carts and history are shared.

| Email | Password | Profile |
|---|---|---|
| `veg@demo.twiggy.test` | `GenieDemo123` | Vegetarian, peanut allergy, Bengaluru |
| `jain@demo.twiggy.test` | `GenieDemo123` | Jain, Mumbai |
| `nonveg@demo.twiggy.test` | `GenieDemo123` | Non-vegetarian, shellfish allergy, Chennai |

## Feature status

| Feature | Status |
|---|---|
| M1 Auth and profile | Done, tested |
| M2 Commerce API and order simulator | Done, tested |
| M3 MCP server | Done; tested with the SDK client, MCP Inspector (local) and a black-box check of the live `/mcp`. Claude Desktop and Cursor not tried |
| M4 Genie agent | Done; tested live with Gemini. Model eval 23/40 |
| M5 Guardrails in code | Done, tested |
| M6 Evals | Done; model and planner results below |
| G1 Streaming and tool trace | Done |
| G2 Preference memory ("my usual", "your usual from X?") | Done, tested |
| G3 Live order tracking (SSE) | Done, checked in a browser |
| Bonus: Hinglish | Done; checked on the live site with one request |
| Bonus: group orders | Done; checked live through the API, and the page in a local browser |
| Bonus: voice | Tested with a simulated microphone; not yet with real speech |
| Bonus: time-of-day and weather suggestions | Done (weather from Open-Meteo); weather tested with a stubbed response |

## Run it

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env   (optional: add LLM_API_KEY)
npm run build && npm start   # http://localhost:3000
```
Node 20+. No database to install: without `DATABASE_URL` it uses embedded Postgres (PGlite). The dataset is seeded on first start. For development run `npm run dev` and `npm run dev:web` side by side.

```bash
npm test          # MCP, guardrail and conversation tests
npm run evals     # end-to-end run of the 40 sample intents
npm run check:model   # is the model key and name working?
node evals/verify-live.mjs <url>   # black-box check of a deployment
```

## Get a test token

```bash
curl -s localhost:3000/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tg_..."}
```
`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Signed-in users can also create a token under **Profile**.

## Connect an MCP client

Endpoint: `POST /mcp` (Streamable HTTP, stateless), header `Authorization: Bearer <token>`.

```bash
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```
Cursor (`~/.cursor/mcp.json`):
```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```
Claude Desktop (`claude_desktop_config.json`, through the `mcp-remote` bridge):
```json
{ "mcpServers": { "twiggy": { "command": "npx",
  "args": ["-y", "mcp-remote", "https://twiggy-genie-o1p2.onrender.com/mcp", "--header", "Authorization:${AUTH}"],
  "env": { "AUTH": "Bearer TOKEN" } } } }
```

| Tool | Does |
|---|---|
| `search_restaurants` | Open restaurants and safe dishes, with cuisine, price, rating, ETA and spice filters |
| `get_menu` | Safe dishes of one restaurant |
| `add_to_cart` | Add, set quantity, or remove (`mode: "set", quantity: 0`) |
| `view_cart` | Cart, totals, warnings, rules in force |
| `preview_order` | Validates and returns a single-use `confirmation_id` (5 min) |
| `place_order` | Needs that id; above ₹2,000 also `confirm_high_value_total` |
| `track_order`, `cancel_order` | Status; cancel while PLACED or ACCEPTED |

## Commerce API

`/api/auth/signup|login|logout`, `/api/me`, `/api/restaurants`, `/api/restaurants/:id/menu`, `/api/cart`, `/api/cart/items`, `/api/orders/preview`, `/api/orders`, `/api/orders/:id`, `/api/orders/stream` (SSE), `/api/chat` (SSE), `/api/group/:code`.

## Eval results

Run on 27 Dec 2026, 40 sample intents, end to end.

| Metric | Gemini 3.5 Flash-Lite | Built-in planner (no LLM) |
|---|---|---|
| Intents where the model was called | 34/40 (code handled the rest) | 0/40 |
| Task success, literal expectation | **23/40** | 35/40 |
| Counting correct refusals of impossible requests | 27/40 | 40/40 |
| Constraint violations | 0 | 0 |
| Average tool calls | 2.48 | 3.35 |
| Latency p50 / p95 | 3.9 s / 11.9 s | 0.10 s / 0.19 s |
| Cost for the run (estimate at paid rates) | $0.072 (about $0.0018 per intent) | $0 |

Cost uses $0.30 input and $2.50 output per million tokens. Raw output is in `evals/results/`.

Model misses include the repeated "jain food, gluten free", "egg fried rice please" and soy-allergy Chinese intents, and the Spice House 7 request. Intents #5, #15, #20, #29 and #34 ask for dishes the dataset does not have in that city.

The planner was developed against these intents, so its score is a regression check, not proof that it handles new phrasing.

## Deploy

1. Create a Neon Postgres database and copy its connection string.
2. Push this repo to GitHub, then create a Render Blueprint from `render.yaml`.
3. Set `DATABASE_URL` and `LLM_API_KEY`.

Without `DATABASE_URL`, data is lost on each redeploy.

## Features

Streaming chat with tool trace, live order tracking (SSE), "order my usual" from history, voice in and out (browser speech APIs, best in Chrome), Hinglish, group orders by shared link, suggestions from time of day and weather.

## AI usage log

| Date | Who or tool | What was done |
|---|---|---|
| 22 Dec 2026 | AI assistant | Generated the code, UI, tests, eval script and docs from the challenge brief and dataset, and ran the tests and planner evals |
| 27 Dec 2026 | Rohit Shrivastava | Deployed to Render, uploaded the code to GitHub, ran the model evals and the live check |

## Known limits

- Opening hours are only enforced with `ENFORCE_OPEN_HOURS=true`, so that tests behave the same at any time of day. `is_open: false` is always enforced.
- Conversation state is held in memory: run one instance. Carts, orders and confirmations are in the database.
- No delivery fee or tax; totals are the sum of dish prices.
- `/api/eval/token` is public, as the contract requires. It is rate limited. Disable it outside evaluation.
- Over MCP, a client's model can call `preview_order` and `place_order` back to back. The server guarantees the preview, the unchanged cart and the echoed high-value total; it cannot prove a human said yes. Genie's own chat does.
