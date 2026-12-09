# Claims

Every public statement about Upfront, with the evidence behind it and how to check it yourself.

**Tiers:** `REPRODUCIBLE`: run the script and get the same number. `VERIFIED-LIVE`: a link you can open (a transaction, a live endpoint). `MODELED`: a calculation on stated assumptions. `NOT-CLAIMED`: things we deliberately do not say.

| Claim | Tier | Evidence | Reproduce |
|---|---|---|---|
| French companies stop paying a median of <!-- num:gap.company.median -->144<!-- /num --> days before the gazette publishes their insolvency | REPRODUCIBLE | [`apps/backtest/results/silent-gap.json`](apps/backtest/results/silent-gap.json): <!-- num:gap.company.n -->43,438<!-- /num --> companies, BODACC opening judgments <!-- num:gap.window.from -->2026-01-01<!-- /num --> to <!-- num:gap.window.to -->2026-11-12<!-- /num --> | `pnpm --filter @upfront/backtest gap` |
| <!-- num:gap.company.over180 -->46%<!-- /num --> of them were silent for more than six months | REPRODUCIBLE | same file, `byPersonType.company.shareOver180Days` | same |
| The delay is before the court, not the gazette: judgment to publication takes a median of <!-- num:gap.lag.median -->9<!-- /num --> days | REPRODUCIBLE | same file, `quality.medianPublicationLagDays` | same |
| On the day they stopped paying, the freelancer policy asks a deposit or more from <!-- num:bt.upfront.caught -->53%<!-- /num --> of failing companies and <!-- num:bt.upfront.falseAlarm -->38%<!-- /num --> of their healthy twins; a rule of thumb: <!-- num:bt.rule.caught -->27%<!-- /num --> and <!-- num:bt.rule.falseAlarm -->17%<!-- /num --> | REPRODUCIBLE | [`apps/backtest/results/backtest.json`](apps/backtest/results/backtest.json), 300 companies, point-in-time public records | `pnpm --filter @upfront/backtest run` (no key: the compiled policy is stored in `packages/serv/src/programs`) |
| Only late or missing accounts separate failing companies from healthy ones in the public record on that day | REPRODUCIBLE | same file, `signs` | same |
| No policy revision has been kept yet. The measured one was worse on the training companies and better on the held-out ones, within the noise of 60 + 60 companies per side | REPRODUCIBLE | [`apps/backtest/results/tuning.json`](apps/backtest/results/tuning.json) | replay any stored program with `decideWith` in `apps/backtest/src/run.ts` |
| Each lookup in a live check is paid in USDC on Base through Kite Agent Passport, with a transaction you can open | VERIFIED-LIVE | [PROOF.md](PROOF.md): transactions for two production checks | open the Basescan links |
| Every live decision is reviewed by Reppo's panel, and a block makes the terms stricter | VERIFIED-LIVE / REPRODUCIBLE | evaluation ids in [PROOF.md](PROOF.md); `packages/engine/test/pipeline.test.ts` ("tightens the terms one notch…") | `pnpm test` |
| SERV compiles a policy into rules once; checks apply them by code, so the same facts and policy always give the same terms | REPRODUCIBLE | `packages/core/test/program.test.ts`, `packages/serv/test/serv.test.ts` ("applies the compiled program…") | `pnpm test` |
| A compiled policy that asks a healthy client for a deposit, or has a rule that fires for everyone, is sent back to SERV and never used | REPRODUCIBLE | `packages/core/test/program.test.ts` ("lintProgram"), `packages/serv/test/serv.test.ts` ("sends a program that asks a healthy client…") | `pnpm test` |
| A decision can never be looser than the hard-fact floor | REPRODUCIBLE | `packages/core/test/validate.test.ts`, `packages/engine/test/pipeline.test.ts` ("lets the hard-fact floor override…") | `pnpm test` |
| A decision that cites a fact that doesn't exist is thrown out and the safe default applies | REPRODUCIBLE | `packages/engine/test/pipeline.test.ts` ("falls back to a deposit…") | `pnpm test` |
| The independent reviewer never sees the client's name, number or VAT | REPRODUCIBLE | `packages/reppo/test/reppo.test.ts` ("never leaks the client's identity…") | `pnpm test` |
| Sole traders are never checked, and nothing is bought for them | REPRODUCIBLE | `packages/engine/test/pipeline.test.ts` ("stops at a sole trader's profile…") | `pnpm test` |
| The check graph gives the same terms as our coded pipeline on <!-- num:graph.check.same -->300<!-- /num --> of <!-- num:graph.check.n -->300<!-- /num --> backtest companies | REPRODUCIBLE (SERV key) | [`apps/backtest/results/graph-replay.json`](apps/backtest/results/graph-replay.json): terms, fired rules, signals, records bought and the SERV run id per company (per-company rows in `results/graph-raw`, not committed) | `SERV_API_KEY=… UPFRONT_GRAPH_CHECK=gr_5fb8809116f71886 pnpm --filter @upfront/backtest graph-replay` |
| The watch graph sets the right alert level on <!-- num:graph.watch.ok -->16<!-- /num --> of <!-- num:graph.watch.n -->16<!-- /num --> cases and the right claim deadline on <!-- num:graph.watch.deadline -->10<!-- /num --> of <!-- num:graph.watch.openings -->10<!-- /num --> real insolvency openings, with <!-- num:graph.watch.false -->0<!-- /num --> false alerts | REPRODUCIBLE (SERV key) | [`apps/backtest/results/graph-watch.json`](apps/backtest/results/graph-watch.json): expected vs returned per case, run ids | `SERV_API_KEY=… UPFRONT_GRAPH_WATCH=gr_fac7cee174cd419c pnpm --filter @upfront/backtest graph-watch` |
| Of the 42 steps in the three graphs, 27 are generated code that runs without a model, 3 are Jev decisions and 12 are agents, each on a pinned model | VERIFIED-LIVE | the graphs in the SERV console; the export in [`apps/web/src/lib/serv-graphs.json`](apps/web/src/lib/serv-graphs.json), drawn at /graphs | open /graphs |
| A check graph run can only buy records about one company, and buys each record once | REPRODUCIBLE | `packages/engine/test/check-on-graph.test.ts` ("refuses records about a second company…", "buys a record once…") | `pnpm test` |
| When the check graph and our code disagree, the stricter terms apply; terms without the registry profile are refused | REPRODUCIBLE | `packages/engine/test/check-on-graph.test.ts` ("takes the stricter terms…", "fails closed when the graph returns terms without…") | `pnpm test` |
| Average loss on a €5,000 invoice to a company that stopped paying: Upfront <!-- num:bt.upfront.loss -->€3,453<!-- /num -->, rule <!-- num:bt.rule.loss -->€4,233<!-- /num -->, Net 30 <!-- num:bt.net30.loss -->€5,000<!-- /num --> | MODELED | assumes the failing client pays nothing and a deposit is paid upfront | `apps/backtest/src/metrics.ts` |

## Hand fixes to the generated graphs

Made in the SERV console, step by step, without regenerating (the graph ids did not change):

- **Check, `compute_credit_signals`.** The step read a strike-off notice as "ceased" unless a notice of another kind followed it, so a company struck off in 2010 that kept filing accounts until 2025 was declined. Now accounts filed after the strike-off also count. Found by the replay (the only disagreement in 300); the ten companies with a strike-off notice were re-run. The description in [`graphs/check.md`](graphs/check.md) was reworded to say this plainly.
- **Policy compiler, `select_draft_disposition`.** The step sent a draft back for a rewrite whenever a problem remained, with no limit, so a run could exhaust its step budget. It now allows one rewrite and then returns the draft with the remaining disagreements as warnings; our code's lint decides whether the program is used.
- **Policy compiler, `identify_fixed_event_subjects`.** Its agent read a rule about a *past* insolvency as a rule about a current liquidation. Its instruction now says so explicitly, and it runs on gpt-5.4-mini instead of gpt-6-luna.
- **Watch, `buy_company_changes`.** At low effort, the lookup agent once returned an empty gazette record without calling the tool (1 of 16 eval cases). It now runs at medium effort, and our code refuses any watch answer that never called the tool and checks that client the coded way instead.
- **Watch, alert writers.** The alerts sometimes came out in French; the instruction now asks for English alerts and a French claim letter.
- **Step budgets.** The policy compiler runs at most 14 steps and the watch at most 8, because SERV reserves credit for the most a run could cost before it starts.

## Not claimed

- Upfront does not predict whether a specific company will fail. It sets payment terms from public evidence and your policy.
- The backtest measures warning signs on the day a company stopped paying; it is not a guarantee of future results, and its false-alarm rate on public records alone is high.
- The policy-revision loop has not yet produced a better policy. We report the revisions it tried, why each was dropped, and how each did on the companies it never saw.
- The silent gap is a lower bound for about a fifth of companies: French law lets a court date the cessation of payments at most 18 months before the judgment.
- The x402 endpoint for agents is built and tested; a paid call from an outside agent has not been recorded yet.
- The free demo pays from our own Kite Passport; your own Passport is not required to try it.
- The check graph is not more accurate than our coded pipeline: it was built to run the same policy the same way, and the replay shows that it does. What it changes is who does each step (code, Jev or a model chosen per step) and that a run is traceable step by step in the SERV console.
- The policy compiler is not deterministic: compiling the same policy twice gave six rules once and seven another time. Checks use the program stored at compile time, so the same facts and policy still give the same terms.
