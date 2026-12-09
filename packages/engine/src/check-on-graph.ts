import { randomUUID } from "node:crypto";
import { applyProgram, clampToFloor, computeFloor, type Decision, type Fact, type Program, type Receipt, stricterOf, type Terms, validateDecision } from "@upfront/core";
import { type GraphClient, runGraph } from "@upfront/serv";
import { type Candidate, deriveFacts, filterAsOf } from "@upfront/sources";
import { type BoughtRecord, buyRecordTool, graphPolicy, paidRecordSource, type RecordSource } from "./graph-tools.ts";
import { type NodeRecord, runNode } from "./graph.ts";
import { type CheckInput, type CheckOutcome, type EngineDeps, finishCheck, liftToFloor } from "./pipeline.ts";

/** What the check graph returns (its output schema, as generated from graphs/check.md). */
export interface CheckGraphOut {
  status: "done" | "needs_choice" | "not_found" | "sole_trader";
  candidates: { siren: string; name: string; city: string | null; active: boolean; matchQuality: string }[] | null;
  terms: { mode: Terms["mode"]; netDays: number | null; depositPct: number | null; creditLimitEur: number | null } | null;
  setBy: "hard_rule" | "policy" | null;
  firedRules: string[];
  /** Plain sentences as the generated graph writes them; an object form with the records named is also accepted. */
  reasons: (string | { text: string; records?: string[] })[] | null;
  invoiceClause: string | null;
  caution: string | null;
  signals: Record<string, unknown> | null;
  evidence: { spentUsd: number; records: { record: string; status: string; priceUsd: number; txHash: string | null }[] } | null;
}

export interface GraphCheckDeps extends EngineDeps {
  graph: { client: GraphClient; id: string };
  /** The policy as compiled into rules: the graph applies it, and our code applies it again to check the graph. */
  program: Program;
  /** Where records come from; defaults to paid lookups through Kite. */
  records?: RecordSource;
}

export interface GraphTrace {
  graphId: string;
  runId: string | null;
  ms: number;
  tokens: { input: number; output: number };
  toolCalls: { record: string; status: string; priceUsd: number; ms: number }[];
  setBy: string | null;
  firedRules: string[];
  invoiceClause: string | null;
  caution: string | null;
  /** Our code's own reading of the same records with the same rules, and whether it agrees with the graph. */
  verify: { agreed: boolean; graphTerms: Terms | null; codeTerms: Terms; codeFired: string[] };
}

/** The records a reason's sentence names, so it can cite their facts. */
function recordsNamedIn(text: string): string[] {
  const t = text.toLowerCase();
  const words: [string, RegExp][] = [
    ["profile", /profile|register|registry|created|age|years old|sole trader/],
    ["gazette", /gazette|liquidation|reorganis|insolvency|proceeding|struck off|strike-off|bodacc/],
    ["filings", /filing|accounts|overdue|filed/],
    ["finances", /financ|revenue|loss|margin|equity|profit/],
    ["court", /court|ruling|judgment/],
    ["vendor_limit", /vendor|credit limit/],
  ];
  return words.filter(([, re]) => re.test(t)).map(([name]) => name);
}

/** SIREN, SIRET or French VAT number, read in code; null for a company name. */
export function sirenOf(query: string): string | null {
  const compact = query.replace(/[\s.\-]/g, "").toUpperCase();
  if (/^\d{9}$/.test(compact)) return compact;
  if (/^\d{14}$/.test(compact)) return compact.slice(0, 9);
  const vat = /^FR[0-9A-Z]{2}(\d{9})$/.exec(compact);
  return vat ? vat[1]! : null;
}

const toTerms = (t: CheckGraphOut["terms"]): Terms | null => {
  if (!t) return null;
  const out: Terms = { mode: t.mode };
  if (t.mode === "net") {
    out.netDays = t.netDays ?? 30;
    if (t.creditLimitEur != null) out.creditLimitEur = t.creditLimitEur;
  }
  if (t.mode === "deposit") out.depositPct = t.depositPct ?? 50;
  return out;
};

const sameTerms = (a: Terms | null, b: Terms) =>
  !!a && a.mode === b.mode && (a.mode !== "deposit" || a.depositPct === b.depositPct) && (a.mode !== "net" || (a.netDays ?? 30) === (b.netDays ?? 30));

/**
 * A check run on the SERV check graph. The graph reads the query, buys the
 * records it judges worth it through our buy_record tool (each one paid in USDC
 * on Base through Kite), computes the signals and applies the policy in code
 * steps, and writes the reasons. Our code then re-derives the terms from the
 * same records with the same rules: when the two disagree the stricter terms
 * win and the check says so. Hard-fact floors, the independent review and the
 * terms text are the same as in every check.
 */
export async function runCheckOnGraph(input: CheckInput, deps: GraphCheckDeps): Promise<CheckOutcome> {
  const checkId = input.checkId ?? randomUUID();
  const nodes: NodeRecord[] = [];
  const receipts: Receipt[] = [];
  const emitNode = (node: NodeRecord) => deps.emit({ type: "node", node });
  const today = deps.now().toISOString().slice(0, 10);
  const refDate = input.asOf ?? today;
  if ((input.jurisdiction ?? "FR") !== "FR") return { kind: "unsupported_jurisdiction", checkId };

  const bought: BoughtRecord[] = [];
  const source =
    deps.records ??
    paidRecordSource({
      kite: deps.kite,
      payer: deps.payer,
      checkId,
      amountEur: input.amountEur,
      netDays: input.netDaysRequested,
      now: deps.now,
      onReceipt: (r) => {
        receipts.push(r);
        deps.emit({ type: "receipt", receipt: r });
      },
    });

  // A company number the user typed is read here, in code: the graph may only buy records about that company.
  const tool = buyRecordTool(source, bought, { siren: sirenOf(input.query) });

  // 1. the graph: resolve, buy, compute, apply, write. One SERV run, paused for each record it buys.
  const run = await runNode(
    { checkId, name: "graph", type: "external", input: { graphId: deps.graph.id, query: input.query, amountEur: input.amountEur } },
    emitNode,
    nodes,
    async () => {
      try {
        const r = await runGraph<CheckGraphOut>(
          deps.graph.client,
          deps.graph.id,
          { query: input.query, amountEur: input.amountEur, today: refDate, policy: graphPolicy(deps.program) },
          [tool],
        );
        const status = r.output ? ("ok" as const) : ("error" as const);
        return {
          value: r,
          output: { graphId: r.graphId, runId: r.runId, status: r.output?.status ?? null, records: bought.map((b) => `${b.record}:${b.status}`), tokens: r.usage },
          model: `graph ${deps.graph.id}`,
          receiptIds: bought.flatMap((b) => (b.receipt ? [b.receipt.id] : [])),
          status,
          error: r.output ? undefined : `no answer: ${r.text.slice(0, 200)}`,
        };
      } catch (e) {
        return { value: null, status: "error" as const, error: String((e as Error).message ?? e) };
      }
    },
  );
  const out = run?.output ?? null;
  if (!out) {
    return { kind: "unavailable", checkId, reason: run ? "the check graph gave no answer" : "the check graph could not be reached", receipts };
  }
  if (out.status === "not_found") return { kind: "not_found", checkId };
  if (out.status === "sole_trader") return { kind: "cannot_check_individual", checkId };
  if (out.status === "needs_choice") {
    const candidates: Candidate[] = (out.candidates ?? []).map((c) => ({
      siren: c.siren,
      name: c.name,
      active: c.active,
      confidence: c.matchQuality === "exact" ? 1 : 0.5,
      nameMatch: c.matchQuality === "exact" ? "exacte" : "partielle",
      city: c.city ?? "",
      naf: "",
      fullyPublic: true,
    }));
    return candidates.length ? { kind: "needs_choice", candidates, checkId } : { kind: "not_found", checkId };
  }

  // 2. the facts behind the records the graph bought, numbered so every reason can cite them.
  const settledBought = bought.filter((b) => b.status === "settled" && b.record !== "search");
  // Terms from a run that never got the registry profile rest on nothing we paid for: fail closed.
  if (!settledBought.some((b) => b.record === "profile")) {
    return { kind: "unavailable", checkId, reason: "the check graph returned terms without the registry profile", receipts };
  }
  let parsed: Fact[] = settledBought.flatMap((b) => b.facts);
  if (input.asOf) parsed = filterAsOf(parsed, input.asOf);
  const documentsFetched = settledBought.some((b) => b.record === "filings");
  const facts = [...parsed, ...deriveFacts(parsed, refDate, { documentsFetched })].map((f, i) => ({ ...f, id: `f_${i + 1}` }));
  // The one company this run bought records for (pinned by the tool).
  const siren = tool.siren() ?? input.query.replace(/\D/g, "").slice(0, 9);
  const name = String(facts.find((f) => f.kind === "identity.name")?.value ?? siren);
  const byRecord = (record: string) => {
    const b = settledBought.find((x) => x.record === record);
    if (!b) return [] as string[];
    const kinds = new Set(b.facts.map((f) => `${f.kind}|${JSON.stringify(f.value)}`));
    return facts.filter((f) => kinds.has(`${f.kind}|${JSON.stringify(f.value)}`)).map((f) => f.id);
  };

  // 3. floors: the hard facts no terms may go below.
  const floor = await runNode({ checkId, name: "floors", type: "script", input: { factCount: facts.length } }, emitNode, nodes, async () => ({
    value: computeFloor(facts),
  }));

  // 4. verify: our code applies the same rules to the same records. Disagreement means the stricter terms win.
  const graphTerms = toTerms(out.terms);
  const verified = await runNode(
    { checkId, name: "verify", type: "script", input: { graphTerms, firedRules: out.firedRules } },
    emitNode,
    nodes,
    async () => {
      const coded = applyProgram(deps.program, facts, { today: refDate, amountEur: input.amountEur });
      // The graph applies the hard rules itself, so it is compared with the policy's terms lifted to the floor.
      const codeTerms = clampToFloor(coded.decision.terms, floor.floor);
      const agreed = sameTerms(graphTerms, codeTerms);
      return { value: { coded, codeTerms, agreed }, output: { agreed, graphTerms, codeTerms, codeFired: coded.fired } };
    },
  );

  const notes: string[] = [...floor.notes];
  const refused = receipts.filter((r) => r.status === "refused");
  if (refused.length) {
    notes.push(`${refused.length} record${refused.length > 1 ? "s were" : " was"} refused by the spending limit; the terms use the records that were bought.`);
  }
  if (out.caution) notes.push(out.caution);

  // The graph's reasons, each tied to the facts of the records it names; the code's reasons when they disagree.
  let raw: Decision;
  if (graphTerms && verified.agreed) {
    const reasons = (out.reasons ?? [])
      .slice(0, 4)
      .map((r) => (typeof r === "string" ? { text: r, records: recordsNamedIn(r) } : { text: r.text, records: r.records ?? recordsNamedIn(r.text) }))
      .map((r) => ({ text: r.text, factIds: [...new Set(r.records.flatMap(byRecord))] }))
      .map((r) => (r.factIds.length ? r : { ...r, factIds: facts.slice(0, 1).map((f) => f.id) }));
    raw = { terms: graphTerms, reasons, confidence: out.caution ? "medium" : "high" };
  } else {
    const strict = graphTerms ? stricterOf(graphTerms, verified.codeTerms) : verified.codeTerms;
    raw = { ...verified.coded.decision, terms: strict, confidence: "medium" };
    notes.push(
      graphTerms
        ? "The check graph and our own reading of the same records disagreed; the stricter terms apply."
        : "The check graph returned no terms; our own reading of the records applies.",
    );
  }
  const v = validateDecision(liftToFloor(raw, floor), facts, floor);
  const proposed = v.ok ? v.decision : null;
  if (!v.ok) notes.push(`The proposed terms failed validation (${v.errors.join("; ")}); the check falls back to safe terms.`);

  const graph: GraphTrace = {
    graphId: deps.graph.id,
    runId: run?.runId ?? null,
    ms: run?.ms ?? 0,
    tokens: { input: run?.usage.inputTokens ?? 0, output: run?.usage.outputTokens ?? 0 },
    toolCalls: (run?.toolCalls ?? []).map((c) => {
      const r = c.result as { record?: string; status?: string; priceUsd?: number };
      return { record: String(r?.record ?? c.args.record ?? "?"), status: String(r?.status ?? "failed"), priceUsd: Number(r?.priceUsd ?? 0), ms: c.ms };
    }),
    setBy: out.setBy,
    firedRules: out.firedRules,
    invoiceClause: out.invoiceClause,
    caution: out.caution,
    verify: { agreed: verified.agreed, graphTerms, codeTerms: verified.codeTerms, codeFired: verified.coded.fired },
  };

  return finishCheck({
    checkId,
    jurisdiction: "FR",
    siren,
    name,
    input,
    facts,
    receipts,
    floor,
    proposed,
    notes,
    nodes,
    deps,
    emitNode,
    extra: { graph },
  });
}
