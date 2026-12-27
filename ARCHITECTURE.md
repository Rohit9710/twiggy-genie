# Architecture

```
React web app ──REST/SSE──> Express ──> Genie agent ──MCP (in-memory)──┐
Claude / Cursor / Inspector ──MCP Streamable HTTP + bearer──> /mcp ────┤
                                                                       v
                                    domain/ (safety, cart, orders, catalog) ──> Postgres / PGlite
```

One process. Every surface goes through `server/domain`, so a rule written there cannot be skipped by choosing another door.

## Data model
`users`, `tokens` (SHA-256 only), `restaurants`, `dishes` (dataset ids kept), `carts` + `cart_items` (one cart per user, one restaurant), `confirmations`, `orders` (items and prices snapshotted). Every user-owned query filters by the user id taken from the token, never from a tool argument.

## Why the confirmation id lives in code
A prompt that says "always confirm" is a request. A model can be talked out of it, and restaurant text in this dataset tries exactly that.
- `preview_order` stores a random id with the user, a hash of the cart, total and address, and an expiry.
- `place_order` rejects ids that are unknown, someone else's, expired, used, or whose cart hash no longer matches. It re-runs diet, allergen and open checks. Consuming the id is one atomic `UPDATE`, so two parallel calls yield one order.
- Genie's model is never offered `place_order`. Code calls it, only when the whole user message is an affirmative and a preview is pending. Any other message discards the pending order.
- Above ₹2,000 the server needs the exact total echoed, and Genie needs a second "yes".

## How the agent decides to ask or act
Code first, model second (`agent/parse.ts`):
- **Ask** when there is nothing to search on (no dish, cuisine, meal, taste, diet, allergen, price, time or restaurant), or the message edits a cart that is empty.
- **Ask** when an edit would break a limit the user stated ("make it five" after "under 300").
- **Offer, don't add** when the dish is unsafe or unavailable.
- **Act** otherwise, then show a preview. The preview is the safety net for a wrong guess.

In model mode the same first checks apply to opening messages; the model handles wording, and code injects stated allergies, diet, price and time limits into its tool calls.

## Guardrails
| Risk | Control |
|---|---|
| Allergen | Checked at search, add, preview and place; dish names are a second signal; synonyms normalised ("nuts" covers peanut and tree nut) |
| Diet | Same path; a request can only tighten the profile |
| Budget | A stated limit is hard (`max_total` on preview); the profile budget is a preference with a warning |
| Injected restaurant text | Descriptions are never selected from the database for any response |

## Eval failures and what changed
1. **Stopped at "I could not find" (#5, #15, #20).** The first run treated a missing dish as a dead end. Checking the data showed the requests were impossible in those cities, so refusal was right but unhelpful. Genie now offers the closest safe options without adding them. The strict score stays 35/40.
2. **Small talk replaced the cart.** A test sent "hmm what is taking so long" with a cart open; the planner treated it as a new request and added a different dish. It now changes nothing unless the message contains something to act on.
3. **The harness throttled itself.** The chat rate limit was keyed by IP, so intents 28 to 40 got HTTP 429. It is now keyed by user.

## Trade-offs
- **One service, not three.** Easier to deploy and review; the agent still speaks real MCP, so it can be split later.
- **Own tool loop, no agent framework.** About 60 lines, with the gates visible.
- **Deterministic planner.** Makes tests and CI free and repeatable and covers model outages. It only understands the phrasings in `parse.ts`.
- **Next:** persist sessions, run model-mode evals with held-out phrasings, add fees, add MCP elicitation so outside clients can collect the "yes" themselves.
