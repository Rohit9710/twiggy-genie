# Twiggy Genie

Order food by saying what you want, from Twiggy's web chat or any MCP-capable assistant. Diet, allergen, budget and confirmation rules are enforced in server code.

**Live URL:** _add after deploying_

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
| M3 MCP server | Done; tested with the SDK client and MCP Inspector. Claude Desktop and Cursor not tried |
| M4 Genie agent | Done with the built-in planner. Model mode tested only with a scripted fake model |
| M5 Guardrails in code | Done, tested |
| M6 Evals | Planner results below; model results not yet measured |
| G1 Streaming and tool trace | Done |
| G2 Preference memory ("my usual") | Done, no automated test |
| G3 Live order tracking (SSE) | Done, checked in a browser |
| Bonus: Hinglish | Done for the planner's phrasings, tested |
| Bonus: group orders | Done; API tested, page not checked in a browser |
| Bonus: voice | Built on browser speech APIs, not yet tested |
| Bonus: time-of-day suggestions | Done |

## Run it

```bash
npm install
cp .env.example .env      # optional: add LLM_API_KEY
npm run build && npm start   # http://localhost:3000
```
Node 20+. No database to install: without `DATABASE_URL` it uses embedded Postgres (PGlite). The dataset is seeded on first start. For development run `npm run dev` and `npm run dev:web` side by side.

```bash
npm test          # MCP, guardrail and conversation tests
npm run evals     # end-to-end run of the 40 sample intents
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
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization: Bearer TOKEN"] } } }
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

Run on 27 Dec 2026 with the **built-in deterministic planner, no LLM**. Raw output: `evals/results/planner.json`.

 {
  date: '2026-12-27T13:18:41.282Z',
  brain: 'built-in deterministic planner (no LLM)',
  intents: 40,
  task_success: '35/40',
  success_counting_honest_refusals: '40/40',
  impossible_in_dataset: [ 5, 15, 20, 29, 34 ],
  constraint_violations: 0,
  avg_tool_calls: 3.35,
  latency_ms_p50: 81,
  latency_ms_p95: 124,
  total_cost_usd: 0,
  cost_priced: true
}

| Metric | Value |
|---|---|
| Intents run | 40 |
| Task success, literal expectation | **35/40** |
| Success if a correct refusal of an impossible request counts | 40/40 |
| Constraint violations | 0 |
| Average tool calls per intent | 3.35 |
| Latency per intent, p50 / p95 | 102 ms / 189 ms (local, embedded database, no model) |
| Model cost | $0 (no model) |

The five misses (#5, #15, #20, #29, #34) ask for something the dataset does not have in that city: paneer biryani in Pune, chicken biryani in Delhi and Pune, a safe dessert under ₹150 in Mumbai and Hyderabad. Genie says so, offers alternatives and adds nothing. The script checks feasibility against the dataset itself.

**Not yet measured: model mode.** These numbers say nothing about an LLM. Run `LLM_API_KEY=... npm run evals` (writes `evals/results/llm.json`) and add the results here. The planner was also developed against these intents, so treat its score as a regression check, not as evidence of generalisation.

## Deploy

1. Create a Neon Postgres database and copy its connection string.
2. Push this repo to GitHub, then create a Render Blueprint from `render.yaml`.
3. Set `DATABASE_URL` and `LLM_API_KEY`.

Without `DATABASE_URL`, data is lost on each redeploy.

## Features

Streaming chat with tool trace, live order tracking (SSE), "order my usual" from history, voice in and out (browser speech APIs, best in Chrome), Hinglish, group orders by shared link, time-of-day suggestions.

## AI usage log

| Date | Tool | What it did |
|---|---|---|
| 27 Dec 2026 | Claude (claude.ai) | Generated the code, UI, tests, eval script and these docs from the challenge brief and dataset, and ran the tests and planner evals |
| _add date_ | _you_ | _what you reviewed, changed, deployed and measured_ |

## Known limits

- Opening hours are only enforced with `ENFORCE_OPEN_HOURS=true`, so that tests behave the same at any time of day. `is_open: false` is always enforced.
- Conversation state is held in memory: run one instance. Carts, orders and confirmations are in the database.
- No delivery fee or tax; totals are the sum of dish prices.
- `/api/eval/token` is public, as the contract requires. It is rate limited. Disable it outside evaluation.
- Over MCP, a client's model can call `preview_order` and `place_order` back to back. The server guarantees the preview, the unchanged cart and the echoed high-value total; it cannot prove a human said yes. Genie's own chat does.
