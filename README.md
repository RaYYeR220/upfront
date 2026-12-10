# Upfront

**French companies stop paying their bills a median of <!-- num:gap.company.median -->144<!-- /num --> days before the official gazette says so.** Upfront tells you how to bill a client before you find out the hard way: Net 30, a deposit, prepayment, or no.

KD Soccer Consulting filed its last accounts for 2019. It stopped paying its debts on 28 March 2025. The gazette published its liquidation on 14 October 2026, 565 days later. Every supplier that sent it an invoice on 30-day terms in between was lending money to a company that had already stopped paying, and the signs were public the whole time.

Upfront is a counterparty check for freelancers, agencies and small suppliers. You type the client (company number, VAT number or name) and the amount. An agent buys the public records it needs, one lookup at a time, applies **your** credit policy, has an independent panel review the decision, and gives you **payment terms**, not a score, with every reason linked to the record that proves it and the receipt for what that record cost.

- **Terms, not a number.** "Net 30 up to €4,000", "30% deposit, balance on delivery", "prepay only", "decline". Ready to paste into the quote.
- **Every reason has a receipt.** Each fact comes from a paid lookup in the public registers (company register, official gazette, filed accounts, commercial courts), paid in USDC on Base through Kite Agent Passport, with its price and transaction.
- **Your policy, compiled.** Write your rules in plain English, or start from a preset. SERV Reasoning compiles them into rules, Upfront tries the rules on ten sample clients before using them, and every check applies the same rules the same way, so each term names the rule that set it.
- **A second opinion on every decision.** An independent evaluation panel (Reppo) reviews each decision against your policy and the facts. If it blocks the decision, the terms get stricter, never looser.
- **It keeps watching.** Clients with open invoices are re-checked for €0.01 a week. You hear from Upfront only when something changes, and if a client enters insolvency you get the deadline to declare your claim and a filled-in declaration.

Try it: **https://upfront.45-77-62-228.sslip.io** · a real check: [KD Soccer Consulting, €6,800](https://upfront.45-77-62-228.sslip.io/c/ce94109b-39ca-4e62-b0fb-bb713e0014b7) · demo video (2:30): https://youtu.be/1mU8PU8KvGU · reviewer guide: [JUDGES.md](JUDGES.md)

## Three SERV graphs run it

Upfront's three main jobs each run as a graph built with SERV Graph Sharding: SERV generated each graph from a plain-English description of the job ([`graphs/`](graphs)), split into steps that are generated code, typed decisions on Jev, or agents on a model chosen per step. The app calls each graph like a model, with its id, and our code checks every answer before it is used.

| Graph | When | Steps | What our code checks |
|---|---|---|---|
| **Check** `gr_5fb8809116f71886` | every check | 22: 16 code, 3 Jev decisions, 3 agents | Re-reads the same paid records with the same rules; the stricter terms win if they differ |
| **Policy compiler** `gr_712f8295d2955621` | once per policy | 9: 4 code, 5 agents | Lints the program again and refuses one that would decide badly |
| **Watch** `gr_fac7cee174cd419c` | every morning per open invoice | 11: 7 code, 4 agents | Takes the company and the date from the database, never from the graph; distrusts a run that never looked at the gazette |

- **Check.** Code reads the query and sets the evidence budget from the amount. An agent (gpt-6-luna) calls our `buy_record` tool for each record; the run pauses, Upfront pays the lookup in USDC on Base through Kite, and the run resumes with the record. Jev decides only three things: which company a name means, whether one more record is worth its price for this invoice, and whether a person should look before the terms go out. Signals, hard rules and the policy are code steps. gpt-5.4-mini writes the reasons and the invoice clause.
- **Policy compiler.** gpt-6.2-sol drafts the rules from the owner's words; gpt-6-sol, a different model, reads the policy on its own and says what it gives ten sample clients; code tests the draft on those clients and sends it back for a rewrite when they disagree.
- **Watch.** An agent buys the gazette notices since the last check; code keeps the new ones, works out the claim deadline and decides how serious the news is; a model is spent only when there is something to write: an alert, and for an insolvency a filled-in claim letter (gpt-6.2-sol).

**Replayed.** The check graph on the <!-- num:graph.check.n -->300<!-- /num --> backtest companies gives the same terms as our code on <!-- num:graph.check.same -->300<!-- /num -->, so it catches the same <!-- num:graph.check.caught -->53%<!-- /num --> of failing clients with the same <!-- num:graph.check.false -->38%<!-- /num --> false alarms, in a median <!-- num:graph.check.median -->13.3 s<!-- /num --> per check. The watch graph on ten real insolvency openings and six quiet or already-seen clients: <!-- num:graph.watch.ok -->16<!-- /num -->/<!-- num:graph.watch.n -->16<!-- /num --> alert levels right, <!-- num:graph.watch.deadline -->10<!-- /num -->/<!-- num:graph.watch.openings -->10<!-- /num --> claim deadlines right, <!-- num:graph.watch.false -->0<!-- /num --> false alerts. What we fixed by hand on the way is in [Honest limits](#honest-limits). The graphs, drawn step by step: https://upfront.45-77-62-228.sslip.io/graphs · how we split them, as posted: https://x.com/BazydloMis57623/status/2131073430355132849

## How a check works

On the check graph a check is `graph → verify → floors → review → terms`: one graph run resolves the company, buys the records, computes the signals and applies the policy, then our code verifies it and the steps below that follow `decide` run as usual. With no graph configured, the same check runs as coded steps:

```
resolve → plan → buy → extract → floors → decide → review → terms
```

| Step | Kind | What happens |
|---|---|---|
| resolve | decision | Company number, SIRET or VAT number goes straight through; a name is searched in the register and, if several companies match, you choose. |
| plan | agent (SERV) | Decides which records are worth buying for this amount: a €400 job gets a cheap check, a €20,000 contract a thorough one. Code keeps the essentials and enforces the budget. |
| buy | external (Kite) | Each record is paid through Kite Agent Passport within a session cap of $0.20 per lookup. A lookup over the cap is refused by Kite and shown, never hidden. |
| extract | script | Typed facts with the date each became public: open and past insolvency proceedings, the court-fixed date payments stopped, accounts on file and how late they are, filed results, court decisions. |
| floors | script | Hard rules no policy can go below: an open liquidation means decline, a reorganisation means prepay. |
| decide | compiled policy (SERV) | Your policy, compiled once by SERV into rules, applied to the facts by code in milliseconds. Every reason names the rule that fired and the facts behind it. |
| review | external (Reppo) | An independent panel judges the decision against the policy and the facts. It sees "Company A", never the name or number. |
| terms | script | The terms, as a sentence and as a clause for the invoice. |

Every step is recorded with its input, output, model, cost and duration, so you can open any check and see why it ended where it did.

### Why the policy is compiled

A policy is the business owner's own rules: "a 30% deposit when the accounts are six months late". Asking a model to re-read them for every client makes the same client get different terms on different days, and makes every check slow and paid. Upfront asks SERV once per policy version: it turns the text into typed rules over eleven signals (age, how late the accounts are, never filed, losses, equity, court decisions, past insolvency, invoice size…), with Prompt Guard screening the text the user wrote. Before the rules are used, code tries them on ten sample clients: a rule that asks a healthy, profitable client for a deposit, or one that fires for everybody, goes back to SERV with the reason. Where the rules and a plain reading of the policy still disagree, the policy page says so. Parts of a policy that no signal can express are listed, never silently dropped.

## Evidence

| | |
|---|---|
| Silent gap, companies, 2026 | median <!-- num:gap.company.median -->144<!-- /num --> days over <!-- num:gap.company.n -->43,438<!-- /num --> liquidations and reorganisations; <!-- num:gap.company.over180 -->46%<!-- /num --> longer than six months |
| Backtest, Upfront (freelancer policy v1) | asks a deposit or more from <!-- num:bt.upfront.caught -->53%<!-- /num --> of companies on the day they stopped paying, and from <!-- num:bt.upfront.falseAlarm -->38%<!-- /num --> of their healthy twins |
| Backtest, a credit controller's rule of thumb | <!-- num:bt.rule.caught -->27%<!-- /num --> and <!-- num:bt.rule.falseAlarm -->17%<!-- /num --> |
| Backtest, Net 30 for everyone | 0% and 0%; loses the whole invoice every time |
| Average loss on a €5,000 invoice to a company that stopped paying | Upfront <!-- num:bt.upfront.loss -->€3,453<!-- /num -->, rule <!-- num:bt.rule.loss -->€4,233<!-- /num -->, Net 30 <!-- num:bt.net30.loss -->€5,000<!-- /num --> |

The backtest takes <!-- num:bt.companies -->300<!-- /num --> companies: 150 that went into liquidation or reorganisation and 150 healthy twins matched on legal form, region, sector and age. Each is checked on the day the court says it stopped paying, with only the records that were public that day (every gazette notice and the national register, free open data). The decision is the freelancer policy as SERV compiled it (<!-- num:bt.rules -->10<!-- /num --> rules), so the whole table replays from the stored program without a key: `pnpm --filter @upfront/backtest run`.

Honest reading: the public record is a weak signal on the day payments stop. Late or missing accounts are the only signs more common among the failing companies; age, losses and missing financials are as common among healthy ones (the [evidence page](https://upfront.45-77-62-228.sslip.io/backtest) lists every sign). Upfront catches almost twice as many failing clients as the rule of thumb, at the price of asking many healthy clients for a deposit, which is why its strict answer is a deposit rather than a refusal.

**Policy revisions.** SERV proposes revisions from the policy's record on <!-- num:tune.train -->180<!-- /num --> of the companies, Reppo reviews each revision, and a revision is kept only if caught-minus-false-alarms improves on those companies; the other <!-- num:tune.holdout -->120<!-- /num --> never decide anything and are reported for every version. So far <!-- num:tune.candidates -->2<!-- /num --> revisions were proposed and none was kept. The one that compiled caught fewer failing companies than it saved in false alarms on the training companies, but did better than the starting policy on the held-out ones; with 60 failing and 60 healthy companies on each side, neither difference is clear of chance. The other did not compile. See [`apps/backtest/results/tuning.json`](apps/backtest/results/tuning.json).

Numbers in this file are rendered from [`apps/backtest/results`](apps/backtest/results) by `pnpm --filter @upfront/backtest render`. None is typed by hand. Proof of live payments and reviews: [PROOF.md](PROOF.md). Every claim and its evidence tier: [CLAIMS.md](CLAIMS.md).

## Run it

```sh
pnpm install
pnpm test

# Replay the backtest from the stored evidence and compiled policy, no key needed
pnpm --filter @upfront/backtest run

# Replay the check graph on the backtest companies, and the watch graph on real insolvency openings (SERV key, nothing paid to Kite)
SERV_API_KEY=… UPFRONT_GRAPH_CHECK=gr_5fb8809116f71886 pnpm --filter @upfront/backtest graph-replay
SERV_API_KEY=… UPFRONT_GRAPH_WATCH=gr_fac7cee174cd419c pnpm --filter @upfront/backtest graph-watch
# Compile the preset policies on the policy-compiler graph and compare with the stored programs
SERV_API_KEY=… pnpm --filter @upfront/backtest compile -- --graph gr_712f8295d2955621

# Local app, without keys or money: recorded registry answers and the committed compiled presets
UPFRONT_OFFLINE=1 IP_SALT=dev pnpm --filter @upfront/api dev
NEXT_PUBLIC_API_BASE=http://localhost:8787 pnpm --filter @upfront/web dev
```

Production needs `SERV_API_KEY`, a Kite Agent Passport login for the paying agent, and optionally `REPPO_API_KEY` and the three graph ids (`UPFRONT_GRAPH_CHECK`, `UPFRONT_GRAPH_POLICY`, `UPFRONT_GRAPH_WATCH`); see [`deploy/.env.example`](deploy/.env.example).

## For agents

- `GET /v1/check?siren=…&amount=…` returns the terms with reasons and evidence. Pay-per-call over x402: $0.50 in USDC on Base.
- MCP server at `/mcp` with `check_client` and `get_check`.

## Honest limits

- France is covered in depth. Other countries are not yet wired.
- Upfront checks companies, not people. Sole traders are refused before anything is bought.
- On public records alone, the backtest's false-alarm rate is high (<!-- num:bt.upfront.falseAlarm -->38%<!-- /num -->). Your own payment history with a client is the obvious missing signal.
- A compiled policy is only as good as its rules. The policy page shows them, with the sample clients and any disagreement, before you rely on them.
- Reppo's evaluation feed is public, so reviews are redacted: the panel judges the reasoning without knowing who the client is.
- The free demo pays from our own Passport with a daily cap.
- Generated graphs needed hand fixes, made in the SERV console without regenerating: the check graph first read a 2010 strike-off as "ceased" although the company kept filing accounts for fifteen years (the replay found it, 1 of 300); the policy compiler could loop on rewrites when one of its checks misread a past insolvency as a current one; the watch's lookup agent, at low effort, once answered without calling its tool (1 of 16). Each fix is described in [CLAIMS.md](CLAIMS.md).
- The policy compiler reads policies strictly and not always the same way twice: it leaves untranslated what no signal can express ("a court ruled *against* it", "ended *under a continuation plan*"). A program is compiled once per policy and stored, so checks themselves always apply the same rules.
- SERV holds a reserve against the most a run could cost before it starts it (about $6.6 for the policy compiler), so compiling a new policy needs that much credit on the account.

## License

MIT
