import type { Fact } from "@upfront/core";

/** The records the check graph can buy, by the name its tool uses. */
export const RECORDS = ["profile", "gazette", "filings", "finances", "court", "vendor_limit"] as const;
export type RecordName = (typeof RECORDS)[number];

/** Lookup key in the evidence menu for each record. */
export const RECORD_LOOKUP: Record<RecordName, string> = {
  profile: "fr.profile",
  gazette: "fr.gazette",
  filings: "fr.filings",
  finances: "fr.finances",
  court: "fr.court",
  vendor_limit: "fr.vendor_limit",
};

const KINDS: Record<RecordName, (k: Fact["kind"]) => boolean> = {
  profile: (k) => k.startsWith("identity.") || k === "status.active" || k === "status.ceased_on",
  gazette: (k) => k === "bodacc.event",
  filings: (k) => k === "accounts.filed",
  finances: (k) => k === "finance.year",
  court: (k) => k === "court.decision",
  vendor_limit: (k) => k === "vendor.credit_limit",
};

export const factsFor = (record: RecordName, facts: Fact[]): Fact[] => facts.filter((f) => KINDS[record](f.kind));

type V = Record<string, unknown>;
const v = (f: Fact | undefined): V => (f?.value && typeof f.value === "object" ? (f.value as V) : {});
const one = (facts: Fact[], kind: Fact["kind"]) => facts.find((f) => f.kind === kind);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: unknown) => (typeof x === "string" && x ? x : null);

/**
 * A record's facts as the small, plain shape the check graph reads. Kept short on
 * purpose: the graph's agent step passes it on to code steps unchanged.
 */
export function recordData(record: RecordName, facts: Fact[]): V {
  const fs = factsFor(record, facts);
  switch (record) {
    case "profile": {
      const legalForm = str(one(fs, "identity.legal_form")?.value);
      const ceased = one(fs, "status.ceased_on");
      const active = one(fs, "status.active");
      return {
        name: str(one(fs, "identity.name")?.value),
        legalForm,
        soleTrader: legalForm ? legalForm.startsWith("1") : false,
        createdOn: str(one(fs, "identity.created_on")?.value),
        naf: str(one(fs, "identity.naf")?.value),
        active: active ? active.value === true : null,
        ceasedOn: ceased && ceased.value !== "unknown" ? str(ceased.value) : null,
      };
    }
    case "gazette": {
      const notices = fs
        .map((f) => {
          const n = v(f);
          const family = str(n.family) ?? "procedure";
          return {
            family,
            // Never null: a notice without a category (a change, a strike-off) is labelled by its family.
            category: str(n.category) ?? family,
            publishedOn: str(n.publishedOn) ?? f.observedAt,
            judgmentDate: str(n.judgmentDate),
            cessationDate: str(n.cessationDate),
          };
        })
        .sort((a, b) => a.publishedOn.localeCompare(b.publishedOn));
      return { notices: notices.slice(-20) };
    }
    case "filings": {
      const all = fs.map((f) => ({ closingDate: str(v(f).closingDate), filedOn: str(v(f).filedOn) ?? f.observedAt })).filter((x) => x.closingDate);
      const byClosing = [...all].sort((a, b) => String(b.closingDate).localeCompare(String(a.closingDate)));
      const lastFiled = [...all].sort((a, b) => b.filedOn.localeCompare(a.filedOn))[0];
      const keep = [...byClosing.slice(0, 3)];
      if (lastFiled && !keep.includes(lastFiled)) keep.push(lastFiled);
      return { count: all.length, filings: keep };
    }
    case "finances": {
      const years = fs
        .map((f) => ({ closingDate: str(v(f).closingDate), revenue: num(v(f).revenue), netIncome: num(v(f).netIncome), equityRatio: num(v(f).equityRatio) }))
        .filter((y) => y.closingDate)
        .sort((a, b) => String(b.closingDate).localeCompare(String(a.closingDate)));
      return { years: years.slice(0, 2) };
    }
    case "court": {
      const decisions = fs
        .map((f) => ({ date: str(v(f).date) ?? f.observedAt, nature: str(v(f).nature) }))
        .sort((a, b) => b.date.localeCompare(a.date));
      return { decisions: decisions.slice(0, 3) };
    }
    case "vendor_limit": {
      const l = v(fs[0]);
      return { riskClass: str(l.riskClass), amountEur: num(l.amountEur) };
    }
  }
}
