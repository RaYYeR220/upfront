# Review Upfront in five minutes

Upfront tells a freelancer or small supplier how to bill a client company: Net 30, a deposit, prepayment or decline. Its three main jobs run on SERV graphs built with Graph Sharding: the **check** (buys the client's public records through a tool the graph calls, each one paid in USDC on Base through Kite, and applies the user's credit policy in code steps), the **policy compiler** (turns the user's plain-English policy into rules and tests them before use) and the **watch** (reads the gazette every morning for clients with open invoices and drafts the claim when one goes insolvent). Our own code checks every graph answer before it is used.

Post with the console screenshots: https://x.com/BazydloMis57623/status/2131073430355132849

## 1. See the three graphs (1 minute)

Open **https://upfront.45-77-62-228.sslip.io/graphs**. Each graph is drawn step by step from its export in the SERV console, coloured by kind: generated code (no model), Jev decisions, and agents with the model chosen for that step. Of 42 steps, 27 are code, 3 are Jev decisions and 12 are agents.

| Graph | Id | Steps | Agents and their models |
|---|---|---|---|
| Check | `gr_5fb8809116f71886` | 16 code, 3 Jev, 3 agents | search and buy_record relays on gpt-6-luna (low); reasons and invoice clause on gpt-5.4-mini |
| Policy compiler | `gr_712f8295d2955621` | 4 code, 5 agents | draft and rewrite on gpt-6.2-sol (medium); an independent reading of ten sample clients on gpt-6-sol, a different model; a scope check and the owner summary on gpt-5.4-mini |
| Watch | `gr_fac7cee174cd419c` | 7 code, 4 agents | the gazette lookup on gpt-6-luna (medium); the claim letter on gpt-6.2-sol; the alerts on gpt-5.4-mini and gpt-6-luna |

Jev makes the three choices in the check that are judgments rather than arithmetic: which company a name means, whether one more record is worth its price for this invoice, and whether a person should look before the terms go out. Everything that can be computed (budgets, signals, filing deadlines, the policy rules, the claim deadline, how serious a gazette notice is) is a code step.

## 2. The replays (1 minute)

- **Check graph, <!-- num:graph.check.n -->300<!-- /num --> companies**: 150 that went insolvent and 150 healthy twins, each checked with only the records public on the day it stopped paying. Same terms as our coded pipeline on <!-- num:graph.check.same -->300<!-- /num -->: <!-- num:graph.check.caught -->53%<!-- /num --> of failing clients asked for a deposit or more, <!-- num:graph.check.false -->38%<!-- /num --> of healthy ones, median <!-- num:graph.check.median -->13.3 s<!-- /num --> per check. [`apps/backtest/results/graph-replay.json`](apps/backtest/results/graph-replay.json).
- **Watch graph**: ten real insolvency openings from the gazette, the day after each was published, plus three clients with no news and three whose notice had already been seen. <!-- num:graph.watch.ok -->16<!-- /num -->/<!-- num:graph.watch.n -->16<!-- /num --> alert levels right, <!-- num:graph.watch.deadline -->10<!-- /num -->/<!-- num:graph.watch.openings -->10<!-- /num --> claim deadlines and days left right, <!-- num:graph.watch.false -->0<!-- /num --> false alerts. [`graph-watch.json`](apps/backtest/results/graph-watch.json).
- **Policy compiler**: the three preset policies compiled, with the rules, the rewrites, what was left untranslated and the warnings shown to the owner. [`graph-compile.json`](apps/backtest/results/graph-compile.json).

The first replay pass disagreed with our code once, on a company struck off in 2010 that kept filing accounts for fifteen years: the generated signals step read the strike-off alone. We fixed that step in the console and re-ran the affected companies. Every hand fix is listed in [CLAIMS.md](CLAIMS.md).

## 3. Run a check (2 minutes)

A check that already ran on the graph: **[KD Soccer Consulting, €6,800](https://upfront.45-77-62-228.sslip.io/c/801cb42b-dbe0-4bab-9bb5-d66c55080869)**: Decline on the open liquidation, four records paid on Base, the graph run, our code agreeing, Reppo agreeing with score 100.

Or go to **[/check](https://upfront.45-77-62-228.sslip.io/check)** and type a French company number (SIREN) or name and an invoice amount. Try `552032534` (Danone) or `841936560` (KD Soccer Consulting). The check panel shows the graph run: its id, the records the graph chose to buy with their prices, and whether our code agreed with its terms. Free checks are limited to three a day per visitor and paid from our own Passport.

## 4. The policy and the evidence (1 minute)

- **[/policy](https://upfront.45-77-62-228.sslip.io/policy)**: a policy in plain English next to the rules compiled from it and what they give ten sample clients.
- **[/backtest](https://upfront.45-77-62-228.sslip.io/backtest)**: French companies stop paying a median of <!-- num:gap.company.median -->144<!-- /num --> days before the gazette publishes their insolvency (<!-- num:gap.company.n -->43,438<!-- /num --> companies in 2026). On the day they stopped paying, the freelancer policy asks a deposit or more from <!-- num:bt.upfront.caught -->53%<!-- /num --> of 150 failing companies and <!-- num:bt.upfront.falseAlarm -->38%<!-- /num --> of their healthy twins; a rule of thumb, <!-- num:bt.rule.caught -->27%<!-- /num --> and <!-- num:bt.rule.falseAlarm -->17%<!-- /num -->.

## Check it yourself

- [`graphs/`](graphs): the plain-English descriptions SERV generated the graphs from.
- [`packages/serv/src/graph.ts`](packages/serv/src/graph.ts): calling a graph and answering its tool calls. [`packages/engine/src/check-on-graph.ts`](packages/engine/src/check-on-graph.ts): the check on the graph and the code that verifies it. [`packages/engine/src/graph-tools.ts`](packages/engine/src/graph-tools.ts): the `buy_record` tool (one company per run, one purchase per record).
- `pnpm install && pnpm test`: the test suite, including a graph stand-in for the check's tool loop.
- `pnpm --filter @upfront/backtest run`: replays the coded backtest without any key.
- [PROOF.md](PROOF.md): payments as Basescan links. [CLAIMS.md](CLAIMS.md): every claim with its evidence tier and what we do not claim. [FEEDBACK.md](FEEDBACK.md): what we measured about SERV, Kite and Reppo, including the graph console.

## What each partner does

| Partner | Its job in Upfront | Where to see it |
|---|---|---|
| SERV Reasoning | Runs the check, the policy compiler and the watch as graphs (Graph Sharding); Jev decides identity, record value and human review | /graphs, the "Graph" step of any check, `packages/serv` |
| Kite Agent Passport | Pays every record the check graph asks for, in USDC on Base, from a session scoped to one data provider and capped per lookup and in total | receipts on any check, [PROOF.md](PROOF.md), `packages/kite` |
| Reppo | Reviews every decision without seeing who the client is; a block makes the terms stricter | the review line on any check, `packages/reppo` |

## For agents

- `GET https://45-77-62-228.sslip.io/v1/check?siren=…&amount=…` returns the terms with reasons and evidence, paid per call over x402 ($0.50 in USDC on Base).
- MCP server at `https://45-77-62-228.sslip.io/mcp` with `check_client` and `get_check`.
