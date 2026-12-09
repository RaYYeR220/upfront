import type { Fact, Program, Receipt } from "@upfront/core";
import type { KiteExecutor, PayerRef } from "@upfront/kite";
import type { GraphTool } from "@upfront/serv";
import { isIndividual } from "./pipeline.ts";
import { factsFor, menuFor, parseCandidates, parseSirenic, RECORD_LOOKUP, RECORDS, recordData, type RecordName, SEARCH_LOOKUP } from "@upfront/sources";

export type BuyRecordName = RecordName | "search";

export interface BoughtRecord {
  record: BuyRecordName;
  status: "settled" | "refused" | "failed";
  priceUsd: number;
  txHash: string | null;
  /** What the graph reads: a small plain shape per record. */
  data: unknown;
  /** The typed facts behind it, kept on our side for the check page and the review. */
  facts: Fact[];
  receipt: Receipt | null;
}

/** Where the check graph's records come from: paid lookups in production, stored public records in a replay. */
export interface RecordSource {
  buy(record: BuyRecordName, args: { siren: string | null; query: string | null }): Promise<BoughtRecord>;
}

export const BUY_RECORD_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  required: ["record", "siren", "query"],
  properties: {
    record: { type: "string", enum: ["search", ...RECORDS] },
    siren: { type: ["string", "null"], description: "The 9-digit company number; null only for a search." },
    query: { type: ["string", "null"], description: "The company name to search for; null otherwise." },
  },
} as const;

/**
 * The check graph's one tool. Each call buys one public record about the client
 * (or searches the register by name) and returns its data and the payment receipt.
 * A record is bought at most once per run, whatever the graph asks.
 */
export function buyRecordTool(source: RecordSource, bought: BoughtRecord[], opts: { siren?: string | null } = {}): GraphTool & { siren(): string | null } {
  const seen = new Map<string, Promise<BoughtRecord>>();
  // One company per run. A number typed by the user pins it up front; otherwise the first record bought does.
  let pinned: string | null = opts.siren ?? null;
  return {
    siren: () => pinned,
    name: "buy_record",
    description:
      "Buy one public record about a French company and return its data with the payment receipt. Records: search (find a company by name), profile, gazette, filings, finances, court, vendor_limit.",
    parameters: BUY_RECORD_PARAMETERS as unknown as Record<string, unknown>,
    async handler(args) {
      const record = String(args.record) as BuyRecordName;
      if (record !== "search" && !(RECORDS as readonly string[]).includes(record)) return { error: `unknown record ${record}` };
      const siren = typeof args.siren === "string" ? args.siren.replace(/\D/g, "") : null;
      const query = typeof args.query === "string" ? args.query : null;
      if (record !== "search" && !/^\d{9}$/.test(siren ?? "")) return { record, status: "failed", priceUsd: 0, txHash: null, data: null, error: "a 9-digit siren is required" };
      if (record === "search" && pinned) return { record, status: "failed", priceUsd: 0, txHash: null, data: null, error: "the company is already identified" };
      if (record !== "search") {
        if (pinned && siren !== pinned) return { record, status: "failed", priceUsd: 0, txHash: null, data: null, error: `this check is about ${pinned}` };
        pinned = siren;
      }
      // Nothing but the registry profile is bought until it has come back and shows a company, not a person.
      if (record !== "search" && record !== "profile") {
        const profile = bought.find((b) => b.record === "profile");
        if (!profile || profile.status !== "settled") {
          return { record, status: "failed", priceUsd: 0, txHash: null, data: null, error: "the registry profile must be bought first and show a company" };
        }
        if ((profile.data as { soleTrader?: boolean } | null)?.soleTrader) {
          return { record, status: "failed", priceUsd: 0, txHash: null, data: null, error: "this is a sole trader: nothing else is bought" };
        }
      }
      const key = record === "search" ? `search:${query}` : record;
      let p = seen.get(key);
      if (!p) {
        p = source.buy(record, { siren, query }).then((b) => {
          bought.push(b);
          return b;
        });
        seen.set(key, p);
      }
      const b = await p;
      return { record: b.record, status: b.status, priceUsd: b.priceUsd, txHash: b.txHash, data: b.data };
    },
  };
}

/** Production: each record is a lookup paid in USDC on Base through Kite Agent Passport. */
export function paidRecordSource(deps: {
  kite: KiteExecutor;
  payer: PayerRef;
  checkId: string;
  amountEur: number;
  netDays?: number;
  now(): Date;
  onReceipt?(r: Receipt): void;
}): RecordSource {
  const menu = menuFor("FR");
  return {
    async buy(record, { siren, query }) {
      const url = record === "search" ? SEARCH_LOOKUP.url(String(query ?? "")) : menu.find((m) => m.key === RECORD_LOOKUP[record])!.url(siren!, { amountEur: deps.amountEur, netDays: deps.netDays ?? 30 });
      const spec = record === "search" ? SEARCH_LOOKUP : menu.find((m) => m.key === RECORD_LOOKUP[record])!;
      const res = await deps.kite.execute({ url, idempotencyKey: `${deps.checkId}:${spec.key}` }, deps.payer);
      deps.onReceipt?.(res.receipt);
      const ok = res.receipt.status === "settled" && res.httpStatus !== null && res.httpStatus >= 200 && res.httpStatus < 300;
      const status = res.receipt.status === "refused" ? "refused" : ok ? "settled" : "failed";
      const base = { record, status, priceUsd: res.receipt.amountUsd, txHash: res.receipt.txHash, receipt: res.receipt } as const;
      if (!ok) return { ...base, data: null, facts: [] };
      if (record === "search") {
        const candidates = parseCandidates(res.body)
          .filter((c) => c.fullyPublic && /^\d{9}$/.test(c.siren))
          .slice(0, 5)
          .map((c) => ({ siren: c.siren, name: c.name, city: c.city, active: c.active, matchQuality: c.nameMatch === "exacte" ? "exact" : "partial" }));
        return { ...base, data: { candidates }, facts: [] };
      }
      const facts = parseSirenic(spec.route!, res.body, { receiptId: res.receipt.id, fetchedAt: deps.now().toISOString().slice(0, 10) });
      const data = recordData(record, facts);
      // A sole trader is a person (legal form in the 1000 series, or a profile not fully public): nothing else is bought.
      if (record === "profile" && isIndividual(res.body)) (data as { soleTrader?: boolean }).soleTrader = true;
      return { ...base, data, facts };
    },
  };
}

/** Replay: the same records, served from public facts as they stood on a past date. Nothing is paid. */
export function storedRecordSource(facts: Fact[]): RecordSource {
  return {
    async buy(record) {
      if (record === "search") return { record, status: "failed", priceUsd: 0, txHash: null, data: null, facts: [], receipt: null };
      // The public records hold no vendor limit (it is computed today, so it would leak the present).
      if (record === "vendor_limit") return { record, status: "failed", priceUsd: 0, txHash: null, data: null, facts: [], receipt: null };
      const price = menuFor("FR").find((m) => m.key === RECORD_LOOKUP[record])!.priceUsd;
      return { record, status: "settled", priceUsd: price, txHash: null, data: recordData(record, facts), facts: factsFor(record, facts), receipt: null };
    },
  };
}

export interface ChangeNotice {
  publishedOn: string;
  family: string;
  category: string | null;
  judgmentDate: string | null;
  court: string | null;
  representative: string | null;
}

const FAMILY: Record<string, string> = { procedure: "procedure", radiation: "radiation", vente: "sale", vente_cession: "sale", modification: "change" };

/** The gazette changes record as the watch graph reads it: one plain row per notice. */
export function changeNotices(facts: Fact[]): ChangeNotice[] {
  return facts
    .filter((f) => f.kind === "bodacc.event")
    .map((f) => {
      const v = (f.value ?? {}) as Record<string, unknown>;
      const fam = String(v.family ?? "change");
      return {
        publishedOn: String(v.publishedOn ?? f.observedAt),
        family: FAMILY[fam] ?? (fam.startsWith("vente") ? "sale" : fam.startsWith("radiation") ? "radiation" : "change"),
        category: typeof v.category === "string" ? v.category : null,
        judgmentDate: typeof v.judgmentDate === "string" ? v.judgmentDate : null,
        court: typeof v.court === "string" ? v.court : null,
        representative: null,
      };
    });
}

export const BUY_CHANGES_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  required: ["siren", "since"],
  properties: {
    siren: { type: "string", description: "The 9-digit company number." },
    since: { type: "string", description: "Return notices published after this date, YYYY-MM-DD." },
  },
} as const;

export interface ChangesResult {
  status: "settled" | "refused" | "failed";
  priceUsd: number;
  txHash: string | null;
  notices: ChangeNotice[];
}

/** The watch graph's one tool: buys the gazette notices published about the client since a date. Bought once per run. */
export function buyChangesTool(buy: (siren: string, since: string) => Promise<ChangesResult>): GraphTool {
  let once: Promise<ChangesResult> | null = null;
  return {
    name: "buy_changes",
    description: "Buy the official gazette notices published about a French company since a date, with the payment receipt.",
    parameters: BUY_CHANGES_PARAMETERS as unknown as Record<string, unknown>,
    async handler(args) {
      const siren = String(args.siren ?? "").replace(/\D/g, "");
      const since = String(args.since ?? "");
      if (!/^\d{9}$/.test(siren) || !/^\d{4}-\d{2}-\d{2}$/.test(since)) return { status: "failed", priceUsd: 0, txHash: null, notices: [], error: "siren and since (YYYY-MM-DD) are required" };
      once ??= buy(siren, since);
      return once;
    },
  };
}

type GraphTerms = { mode: string; netDays: number | null; depositPct: number | null; creditLimitEur: number | null };
const graphTerms = (t: { mode: string; netDays?: number | null; depositPct?: number | null; creditLimitEur?: number | null }): GraphTerms => ({
  mode: t.mode,
  netDays: t.netDays ?? null,
  depositPct: t.depositPct ?? null,
  creditLimitEur: t.creditLimitEur ?? null,
});

/** The compiled policy in the exact shape the check graph's input schema takes (strict: no extra fields, unused numbers null). */
export function graphPolicy(p: Program) {
  return {
    default: graphTerms(p.default),
    creditLimitIsInvoice: p.creditLimitIsInvoice,
    maxNetDays: p.maxNetDays,
    rules: p.rules.map((r) => ({
      id: r.id,
      when: {
        all: r.when.all.map((c) => ({ signal: c.signal, op: c.op, value: c.value })),
        any: r.when.any.map((c) => ({ signal: c.signal, op: c.op, value: c.value })),
        atLeast: r.when.atLeast ? { n: r.when.atLeast.n, rules: [...r.when.atLeast.rules] } : null,
      },
      then: graphTerms(r.then),
      why: r.why,
    })),
  };
}
