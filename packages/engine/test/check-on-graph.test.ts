import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Policy, type Program, parseProgram } from "@upfront/core";
import { FakeKite, type FakeRoute } from "@upfront/kite";
import type { GraphClient } from "@upfront/serv";
import { describe, expect, it } from "vitest";
import { type CheckGraphOut, runCheckOnGraph } from "../src/check-on-graph.ts";
import type { EngineEvent, ServPort } from "../src/pipeline.ts";

const fx = (n: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, "../../sources/test/fixtures/sirenic", `${n}.json`), "utf8"));

const API = "https://api.sirenic.eu/v1";
const DANONE = "552032534";
const ROUTES: Record<string, FakeRoute> = {
  [`${API}/entreprise/${DANONE}`]: { status: 200, body: fx("entreprise-siren"), priceUsd: 0.005 },
  [`${API}/entreprise/${DANONE}/alertes`]: { status: 200, body: { procedures_collectives: [] }, priceUsd: 0.01 },
  [`${API}/entreprise/${DANONE}/documents`]: { status: 200, body: fx("entreprise-siren-documents"), priceUsd: 0.02 },
};

const policy: Policy = { id: "freelancer", name: "Freelancer", version: 1, text: "Default: Net 30.", hash: "h1" };

function program(rules: unknown[] = []): Program {
  const p = parseProgram({
    default: { mode: "net", netDays: 30, depositPct: null, creditLimitEur: null },
    creditLimitIsInvoice: true,
    maxNetDays: 45,
    rules,
    untranslated: [],
  });
  if (!p.ok) throw new Error(p.errors.join("; "));
  return p.program;
}

const OLD_COMPANY_DEPOSIT = {
  id: "older_than_ten_years",
  when: { all: [{ signal: "age_months", op: ">=", value: 120 }], any: [], atLeast: null },
  then: { mode: "deposit", netDays: null, depositPct: 30, creditLimitEur: null },
  why: "Ask a deposit from companies older than ten years.",
};

type Resp = { id: string; output: unknown[]; output_text?: string };

/** A stand-in for the SERV graph endpoint: each call gets the next scripted response. */
function fakeGraph(steps: ((n: number) => Resp)[]) {
  const calls: Record<string, unknown>[] = [];
  const create = (params: Record<string, unknown>) => {
    calls.push(params);
    const step = steps[calls.length - 1];
    if (!step) throw new Error("graph called more times than scripted");
    const data = step(calls.length - 1);
    return Object.assign(Promise.resolve(data), {
      withResponse: async () => ({ data, response: { headers: new Headers({ "x-openserv-request-id": "run-1" }) } }),
    });
  };
  return { client: { responses: { create } } as unknown as GraphClient, calls };
}

const buy = (record: string) => (n: number): Resp => ({
  id: `resp_${n}`,
  output: [{ type: "function_call", name: "buy_record", call_id: `call_${n}`, arguments: JSON.stringify({ record, siren: DANONE, query: null }) }],
});

const answer = (out: Partial<CheckGraphOut>) => (n: number): Resp => ({
  id: `resp_${n}`,
  output: [],
  output_text: JSON.stringify({
    status: "done",
    candidates: null,
    terms: { mode: "net", netDays: 30, depositPct: null, creditLimitEur: 5000 },
    setBy: "policy",
    firedRules: [],
    reasons: ["No deposit, prepayment or decline rule applies: the register shows a company trading for decades, and the gazette has no proceeding."],
    invoiceClause: "Payment due 30 days from the invoice date.",
    caution: null,
    signals: {},
    evidence: { spentUsd: 0.015, records: [] },
    ...out,
  }),
});

const noServ = {} as ServPort;

function deps(graph: { client: GraphClient }, p: Program) {
  const events: EngineEvent[] = [];
  return {
    events,
    d: {
      kite: new FakeKite(ROUTES),
      payer: { payer: "house" as const, home: "/tmp/house" },
      serv: noServ,
      reppo: null,
      now: () => new Date("2026-11-12T10:00:00Z"),
      emit: (e: EngineEvent) => events.push(e),
      graph: { client: graph.client, id: "gr_test" },
      program: p,
    },
  };
}

describe("runCheckOnGraph", () => {
  it("pays for each record the graph asks for, and keeps its terms when our code agrees", async () => {
    const g = fakeGraph([buy("profile"), buy("gazette"), answer({})]);
    const { d, events } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    expect(out.kind).toBe("done");
    if (out.kind !== "done") return;
    expect(out.result.final.mode).toBe("net");
    expect(out.result.graph?.verify.agreed).toBe(true);
    expect(out.result.graph?.runId).toBe("run-1");
    expect(out.result.graph?.toolCalls.map((c) => c.record)).toEqual(["profile", "gazette"]);
    expect(out.result.receipts.map((r) => r.status)).toEqual(["settled", "settled"]);
    expect(events.filter((e) => e.type === "receipt")).toHaveLength(2);
    // Every reason cites facts from the records it names.
    expect(out.result.finalReasons[0]!.factIds.length).toBeGreaterThan(0);
    // The run sends the policy in the graph's strict input shape and resumes with the tool results.
    expect(JSON.parse(String(g.calls[0]!.instructions)).policy.rules).toEqual([]);
    expect(g.calls[1]!.previous_response_id).toBe("resp_0");
    // A company profile is never marked as a sole trader.
    const profileOut = JSON.parse(String((g.calls[1]!.input as { output: string }[])[0]!.output));
    expect(profileOut.data.soleTrader).toBe(false);
  });

  it("takes the stricter terms when our code reads the records differently", async () => {
    const g = fakeGraph([buy("profile"), buy("gazette"), answer({})]);
    const { d } = deps(g, program([OLD_COMPANY_DEPOSIT]));
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    if (out.kind !== "done") throw new Error(out.kind);
    expect(out.result.graph?.verify.agreed).toBe(false);
    expect(out.result.final).toMatchObject({ mode: "deposit", depositPct: 30 });
    expect(out.result.notes.join(" ")).toMatch(/disagreed/);
  });

  it("buys a record once however many times the graph asks", async () => {
    const g = fakeGraph([buy("profile"), buy("profile"), answer({})]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    if (out.kind !== "done") throw new Error(out.kind);
    expect(out.result.receipts).toHaveLength(1);
  });

  it("hands a name with several matches back to the user", async () => {
    const g = fakeGraph([
      answer({
        status: "needs_choice",
        terms: null,
        candidates: [
          { siren: "111111111", name: "LUMEN SAS", city: "Lyon", active: true, matchQuality: "partial" },
          { siren: "222222222", name: "LUMEN STUDIO", city: "Paris", active: true, matchQuality: "partial" },
        ],
      }),
    ]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: "Lumen", amountEur: 5000, policy, review: "skip" }, d);
    expect(out.kind).toBe("needs_choice");
    if (out.kind === "needs_choice") expect(out.candidates.map((c) => c.siren)).toEqual(["111111111", "222222222"]);
  });

  it("fails closed when the graph cannot be reached", async () => {
    const g = fakeGraph([]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    expect(out.kind).toBe("unavailable");
  });
});

describe("buy_record tool", () => {
  it("refuses records about a second company in the same run", async () => {
    const g = fakeGraph([
      buy("profile"),
      (n) => ({
        id: `resp_${n}`,
        output: [{ type: "function_call", name: "buy_record", call_id: `call_${n}`, arguments: JSON.stringify({ record: "gazette", siren: "999999999", query: null }) }],
      }),
      answer({}),
    ]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    if (out.kind !== "done") throw new Error(out.kind);
    expect(out.result.receipts).toHaveLength(1);
    expect(out.result.entity.id).toBe(DANONE);
    expect(out.result.graph?.toolCalls.map((c) => c.status)).toEqual(["settled", "failed"]);
  });
});

describe("graph answers without evidence", () => {
  it("fails closed when the graph returns terms without buying the registry profile", async () => {
    const g = fakeGraph([answer({})]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, d);
    expect(out.kind).toBe("unavailable");
  });
});

describe("profile gate in the buy_record tool", () => {
  it("buys nothing else until the registry profile has come back", async () => {
    const routes = { ...ROUTES, [`${API}/entreprise/${DANONE}`]: { status: 503, body: {}, priceUsd: 0.005 } };
    const g = fakeGraph([buy("profile"), buy("gazette"), buy("filings"), answer({})]);
    const { d } = deps(g, program());
    const out = await runCheckOnGraph({ query: DANONE, amountEur: 5000, policy, review: "skip" }, { ...d, kite: new FakeKite(routes) });
    expect(out.kind).toBe("unavailable");
    if (out.kind === "unavailable") expect(out.receipts).toHaveLength(1);
  });
});

describe("hard rules on the graph", () => {
  it("agrees with a graph that declines an open liquidation, and keeps its reason", async () => {
    const KD = "841936560";
    const routes: Record<string, FakeRoute> = {
      [`${API}/entreprise/${KD}`]: { status: 200, body: { ...(fx("entreprise-siren") as object), siren: KD, denomination: "KD SOCCER CONSULTING" }, priceUsd: 0.005 },
      [`${API}/entreprise/${KD}/alertes`]: { status: 200, body: fx("entreprise-siren-alertes"), priceUsd: 0.01 },
    };
    const buyKd = (record: string) => (n: number): Resp => ({
      id: `resp_${n}`,
      output: [{ type: "function_call", name: "buy_record", call_id: `call_${n}`, arguments: JSON.stringify({ record, siren: KD, query: null }) }],
    });
    const g = fakeGraph([
      buyKd("profile"),
      buyKd("gazette"),
      answer({
        terms: { mode: "decline", netDays: null, depositPct: null, creditLimitEur: null },
        setBy: "hard_rule",
        firedRules: ["open_liquidation"],
        reasons: ["The gazette shows an open liquidation proceeding, so the terms are decline."],
      }),
    ]);
    const { d } = deps(g, program([OLD_COMPANY_DEPOSIT]));
    const out = await runCheckOnGraph({ query: KD, amountEur: 6800, policy, review: "skip" }, { ...d, kite: new FakeKite(routes) });
    if (out.kind !== "done") throw new Error(out.kind);
    expect(out.result.final.mode).toBe("decline");
    expect(out.result.graph?.verify.agreed).toBe(true);
    expect(out.result.finalReasons[0]!.text).toMatch(/liquidation/);
    expect(out.result.finalReasons[0]!.factIds.length).toBeGreaterThan(0);
  });
});
