// Runs the watch graph (SERV Graph Sharding) on real insolvency openings from the backtest
// cohort, the day after each was published in the official gazette, and on clients with no
// news or only news already seen. Checks what the graph decided against what it should have:
// the alert level, the claim deadline (two months after publication) and the days left.
// The gazette record is served from the cohort; nothing is paid.
//
//   SERV_API_KEY=... UPFRONT_GRAPH_WATCH=gr_... pnpm --filter @upfront/backtest graph-watch [-- --openings 10 --quiet 3 --known 3]
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { addMonths } from "@upfront/core";
import { buyChangesTool, type ChangeNotice } from "@upfront/engine";
import { graphClient, runGraph } from "@upfront/serv";
import type { CohortRow } from "./cohort.ts";

const RESULTS = fileURLToPath(new URL("../results/", import.meta.url));

interface WatchOut {
  severity: string;
  alert: string | null;
  claim: { deadline: string; daysLeft: number; court: string | null; representative: string | null; letter: string } | null;
  newNotices: { publishedOn: string; family: string; category: string | null; kind: string }[];
}

const day = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: { openings: { type: "string", default: "10" }, quiet: { type: "string", default: "3" }, known: { type: "string", default: "3" }, only: { type: "string" }, repeat: { type: "string", default: "1" } },
  });
  const key = process.env.SERV_API_KEY;
  const graphId = process.env.UPFRONT_GRAPH_WATCH;
  if (!key || !graphId) throw new Error("SERV_API_KEY and UPFRONT_GRAPH_WATCH are required");
  const client = graphClient(key);
  const cohort = JSON.parse(await readFile(join(RESULTS, "cohort.json"), "utf8")) as { failing: CohortRow[] };
  // Every k-th opening, so liquidations and reorganisations both appear.
  const failing = cohort.failing.filter((r) => r.publishedOn);
  const step = Math.max(1, Math.floor(failing.length / Number(values.openings)));
  const openings = failing.filter((_, i) => i % step === 0).slice(0, Number(values.openings));

  type Case = { kind: "opening" | "quiet" | "known"; row: CohortRow; notices: ChangeNotice[]; known: { publishedOn: string; family: string; category: string }[] };
  const notice = (r: CohortRow): ChangeNotice => ({
    publishedOn: r.publishedOn,
    family: "procedure",
    category: r.nature === "liquidation" ? "ouverture_liquidation" : "ouverture_redressement",
    judgmentDate: r.judgmentDate,
    court: null,
    representative: null,
  });
  const cases: Case[] = [
    ...openings.map((row) => ({ kind: "opening" as const, row, notices: [notice(row)], known: [] })),
    ...failing.slice(1, 1 + Number(values.quiet)).map((row) => ({ kind: "quiet" as const, row, notices: [], known: [] })),
    ...failing.slice(2 + Number(values.quiet), 2 + Number(values.quiet) + Number(values.known)).map((row) => {
      const n = notice(row);
      return { kind: "known" as const, row, notices: [n], known: [{ publishedOn: n.publishedOn, family: n.family, category: n.category ?? "" }] };
    }),
  ];

  if (values.only) {
    const keep = cases.filter((c) => c.row.siren === values.only);
    cases.length = 0;
    for (let i = 0; i < Number(values.repeat); i++) cases.push(...keep);
  }
  const rows: ({ kind: string; siren: string } & Record<string, unknown>)[] = [];
  for (const c of cases) {
    const today = day(c.row.publishedOn, 1);
    const lastCheckedOn = day(c.row.publishedOn, -7);
    const tool = buyChangesTool(async () => ({ status: "settled", priceUsd: 0.01, txHash: null, notices: c.notices }));
    const input = {
      siren: c.row.siren,
      name: `Client ${c.row.siren}`,
      invoice: { amountEur: 5000, dueOn: day(c.row.publishedOn, -20) },
      knownNotices: c.known,
      lastCheckedOn,
      today,
    };
    const expected = {
      severity: c.kind === "opening" ? "insolvency" : "none",
      deadline: c.kind === "opening" ? addMonths(c.row.publishedOn, 2) : null,
      daysLeft: c.kind === "opening" ? daysBetween(today, addMonths(c.row.publishedOn, 2)) : null,
    };
    try {
      const run = await runGraph<WatchOut>(client, graphId, input, [tool]);
      const o = run.output;
      const row = {
        kind: c.kind,
        siren: c.row.siren,
        nature: c.row.nature,
        publishedOn: c.row.publishedOn,
        expected,
        got: { severity: o?.severity ?? null, deadline: o?.claim?.deadline ?? null, daysLeft: o?.claim?.daysLeft ?? null },
        severityOk: o?.severity === expected.severity,
        deadlineOk: expected.deadline === (o?.claim?.deadline ?? null),
        daysLeftOk: expected.daysLeft === (o?.claim?.daysLeft ?? null),
        letterMentionsSiren: c.kind === "opening" ? !!o?.claim?.letter && o.claim.letter.replace(/\s/g, "").includes(c.row.siren) : null,
        alert: o?.alert ?? null,
        toolCalls: run.toolCalls.length,
        runId: run.runId,
        ms: run.ms,
      };
      rows.push(row);
      process.stderr.write(`${c.kind} ${c.row.siren} severity ${row.got.severity}/${expected.severity} deadline ${row.got.deadline}/${expected.deadline} daysLeft ${row.got.daysLeft}/${expected.daysLeft} tool ${run.toolCalls.length} ${run.ms}ms\n`);
    } catch (e) {
      rows.push({ kind: c.kind, siren: c.row.siren, error: String((e as Error).message ?? e).slice(0, 300) });
      process.stderr.write(`${c.kind} ${c.row.siren} ERROR ${String(e).slice(0, 160)}\n`);
    }
  }
  const ok = (k: string) => rows.filter((r) => (r as Record<string, unknown>)[k] === true).length;
  const opening = rows.filter((r) => r.kind === "opening");
  const summary = {
    generatedAt: new Date().toISOString(),
    graphId,
    cases: rows.length,
    severityCorrect: ok("severityOk"),
    openings: opening.length,
    deadlineCorrect: opening.filter((r) => (r as { deadlineOk?: boolean }).deadlineOk).length,
    daysLeftCorrect: opening.filter((r) => (r as { daysLeftOk?: boolean }).daysLeftOk).length,
    lettersWithSiren: opening.filter((r) => (r as { letterMentionsSiren?: boolean }).letterMentionsSiren).length,
    falseAlerts: rows.filter((r) => r.kind !== "opening" && (r as { got?: { severity: string | null } }).got?.severity !== "none").length,
    rows,
  };
  await writeFile(join(RESULTS, "graph-watch.json"), `${JSON.stringify(summary, null, 2)}\n`);
  process.stderr.write(
    `severity ${summary.severityCorrect}/${summary.cases}; deadline ${summary.deadlineCorrect}/${summary.openings}; days left ${summary.daysLeftCorrect}/${summary.openings}; false alerts ${summary.falseAlerts}\n`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
