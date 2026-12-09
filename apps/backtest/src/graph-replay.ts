// Runs the check graph (SERV Graph Sharding) on every backtest company, with the graph's
// buy_record tool served from the public records as they stood on the day the company
// stopped paying, and compares its terms with the same policy applied by our own code.
//
//   SERV_API_KEY=... UPFRONT_GRAPH_CHECK=gr_... pnpm --filter @upfront/backtest graph-replay [-- --limit 5]
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Fact, Terms } from "@upfront/core";
import { type BoughtRecord, buyRecordTool, graphPolicy, storedRecordSource } from "@upfront/engine";
import { graphClient, loadPolicy, runGraph } from "@upfront/serv";
import { armMetrics, type EvalRow, flagged, STANDARD_INVOICE_EUR } from "./metrics.ts";
import { decideWith, programFor, type Saved } from "./run.ts";

const RESULTS = fileURLToPath(new URL("../results/", import.meta.url));
const OUT = join(RESULTS, "graph-raw");

/** Facts our own code derives from others: the graph computes these itself, so it gets only what was bought. */
const DERIVED = new Set<Fact["kind"]>(["accounts.overdue_months", "accounts.late_filing_months", "accounts.never_filed", "proceeding.open", "proceeding.past", "status.ceased_on"]);

interface GraphOut {
  status: string;
  terms: { mode: Terms["mode"]; netDays: number | null; depositPct: number | null; creditLimitEur: number | null } | null;
  setBy: string | null;
  firedRules: string[];
  signals: Record<string, unknown>;
  evidence: { spentUsd: number; records: { record: string; status: string }[] };
}

interface Row {
  siren: string;
  group: "failing" | "control";
  T: string;
  coded: Terms;
  graph: Terms | null;
  graphStatus: string | null;
  setBy: string | null;
  firedRules: string[];
  signals: Record<string, unknown> | null;
  records: string[];
  runId: string | null;
  ms: number;
  usage: { inputTokens: number; outputTokens: number };
  error?: string;
}

const toTerms = (t: GraphOut["terms"]): Terms | null => {
  if (!t) return null;
  const out: Terms = { mode: t.mode };
  if (t.mode === "net") {
    out.netDays = t.netDays ?? 30;
    if (t.creditLimitEur != null) out.creditLimitEur = t.creditLimitEur;
  }
  if (t.mode === "deposit") out.depositPct = t.depositPct ?? 50;
  return out;
};
const same = (a: Terms | null, b: Terms | null) => !!a && !!b && a.mode === b.mode && (a.mode !== "deposit" || a.depositPct === b.depositPct);

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== "--"), options: { limit: { type: "string", default: "0" }, concurrency: { type: "string", default: "3" } } });
  const key = process.env.SERV_API_KEY;
  const graphId = process.env.UPFRONT_GRAPH_CHECK;
  if (!key || !graphId) throw new Error("SERV_API_KEY and UPFRONT_GRAPH_CHECK are required");
  const client = graphClient(key);
  const policy = loadPolicy("freelancer");
  const compiled = await programFor(policy);
  await mkdir(OUT, { recursive: true });

  let files = (await readdir(join(RESULTS, "raw"))).sort();
  const limit = Number(values.limit);
  if (limit > 0) {
    // Keep failing companies and their controls balanced in a small run.
    const f = files.filter((x) => x.startsWith("failing")).slice(0, Math.ceil(limit / 2));
    const c = files.filter((x) => x.startsWith("control")).slice(0, Math.floor(limit / 2));
    files = [...f, ...c];
  }

  const queue = [...files];
  let done = 0;
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      while (queue.length) {
        const file = queue.shift()!;
        const outFile = join(OUT, file);
        if (existsSync(outFile)) continue;
        const s = JSON.parse(await readFile(join(RESULTS, "raw", file), "utf8")) as Saved;
        if (s.outcome !== "done") continue;
        const coded = decideWith(compiled, s.facts, s.T);
        const bought: BoughtRecord[] = [];
        const tool = buyRecordTool(storedRecordSource(s.facts.filter((f) => !DERIVED.has(f.kind))), bought);
        const row: Row = { siren: s.siren, group: s.group, T: s.T, coded, graph: null, graphStatus: null, setBy: null, firedRules: [], signals: null, records: [], runId: null, ms: 0, usage: { inputTokens: 0, outputTokens: 0 } };
        try {
          const run = await runGraph<GraphOut>(client, graphId, { query: s.siren, amountEur: STANDARD_INVOICE_EUR, today: s.T, policy: graphPolicy(compiled.program) }, [tool]);
          Object.assign(row, {
            graph: toTerms(run.output?.terms ?? null),
            graphStatus: run.output?.status ?? null,
            setBy: run.output?.setBy ?? null,
            firedRules: run.output?.firedRules ?? [],
            signals: run.output?.signals ?? null,
            records: bought.map((b) => b.record),
            runId: run.runId,
            ms: run.ms,
            usage: run.usage,
            ...(run.output ? {} : { error: `no JSON answer: ${run.text.slice(0, 160)}` }),
          });
        } catch (e) {
          row.error = String((e as Error).message ?? e).slice(0, 300);
        }
        if (!row.error) await writeFile(outFile, JSON.stringify(row));
        done++;
        process.stderr.write(`${done} ${s.group} ${s.siren} T=${s.T} coded=${row.coded.mode} graph=${row.graph?.mode ?? row.error} ${row.ms}ms\n`);
      }
    }),
  );

  // Summarise every replayed company on disk.
  const rows: Row[] = [];
  for (const f of await readdir(OUT)) rows.push(JSON.parse(await readFile(join(OUT, f), "utf8")) as Row);
  const answered = rows.filter((r) => r.graph);
  const agree = answered.filter((r) => same(r.graph, r.coded));
  const evalRows = (arm: "graph" | "coded"): EvalRow[] => answered.map((r) => ({ siren: r.siren, group: r.group, T: r.T, arms: { upfront: arm === "graph" ? r.graph : r.coded } }));
  const ms = answered.map((r) => r.ms).sort((a, b) => a - b);
  const out = {
    generatedAt: new Date().toISOString(),
    graphId,
    policy: { id: policy.id, version: policy.version, hash: policy.hash },
    companies: rows.length,
    answered: answered.length,
    agreement: { sameTerms: agree.length, share: answered.length ? Math.round((agree.length / answered.length) * 1000) / 1000 : 0 },
    flaggedAgreement: answered.filter((r) => flagged(r.graph!) === flagged(r.coded)).length,
    metrics: { graph: armMetrics(evalRows("graph"), "upfront"), coded: armMetrics(evalRows("coded"), "upfront") },
    medianMs: ms[Math.floor(ms.length / 2)] ?? null,
    tokens: answered.reduce((a, r) => ({ input: a.input + r.usage.inputTokens, output: a.output + r.usage.outputTokens }), { input: 0, output: 0 }),
    recordsBought: Object.fromEntries(["profile", "gazette", "filings", "finances", "court", "vendor_limit"].map((k) => [k, answered.filter((r) => r.records.includes(k)).length])),
    disagreements: rows
      .filter((r) => r.graph && !same(r.graph, r.coded))
      .map((r) => ({ siren: r.siren, group: r.group, T: r.T, coded: r.coded, graph: r.graph, setBy: r.setBy, firedRules: r.firedRules, records: r.records, signals: r.signals, runId: r.runId })),
  };
  await writeFile(join(RESULTS, "graph-replay.json"), `${JSON.stringify(out, null, 2)}\n`);
  process.stderr.write(`agreement ${out.agreement.sameTerms}/${out.answered}; graph ${JSON.stringify(out.metrics.graph)}; coded ${JSON.stringify(out.metrics.coded)}\n`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
