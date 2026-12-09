import { randomBytes, randomUUID } from "node:crypto";
import type { Client } from "@libsql/client";
import { computeFloor, type Fact } from "@upfront/core";
import { buyChangesTool, type ChangesResult, changeNotices, claimDeadline, claimDraft, liquidatorFromNotice } from "@upfront/engine";
import type { KiteExecutor, PayerRef } from "@upfront/kite";
import { type GraphClient, type GraphRun, runGraph } from "@upfront/serv";
import { deriveFacts, parseSirenic, WATCH_LOOKUP } from "@upfront/sources";
import { houseSpentLastDay, insertReceipt } from "./repo.ts";
import type { Notifier } from "./telegram.ts";

export interface WatchRow {
  id: string;
  siren: string;
  label: string | null;
  invoiceAmountEur: number;
  dueOn: string | null;
  lastCheckedOn: string;
  token: string;
  /** Single-use token for the Telegram deep link; cleared once a chat is linked. */
  linkToken: string | null;
  telegramChatId: string | null;
}

const toWatch = (r: Record<string, unknown>): WatchRow => ({
  id: String(r.id),
  siren: String(r.siren),
  label: (r.label as string | null) ?? null,
  invoiceAmountEur: Number(r.invoice_amount_eur),
  dueOn: (r.due_on as string | null) ?? null,
  lastCheckedOn: String(r.last_checked_on),
  token: String(r.token),
  linkToken: (r.link_token as string | null) ?? null,
  telegramChatId: (r.telegram_chat_id as string | null) ?? null,
});

export async function createWatch(
  db: Client,
  w: { siren: string; label?: string; invoiceAmountEur: number; dueOn?: string; since: string; lastCheckId?: string; ipHash?: string | null },
  limits?: { maxActive: number; maxPerIp: number },
): Promise<WatchRow | null> {
  const id = randomUUID();
  const token = randomBytes(18).toString("base64url");
  const linkToken = randomBytes(18).toString("base64url");
  const values = [id, new Date().toISOString(), w.siren, w.label ?? null, w.invoiceAmountEur, w.dueOn ?? null, w.since, token, linkToken, w.ipHash ?? null, w.lastCheckId ?? null];
  // One statement: the caps are checked and the row inserted atomically, so parallel requests can't overshoot.
  const r = limits
    ? await db.execute({
        sql: `INSERT INTO watches (id, created_at, siren, label, invoice_amount_eur, due_on, last_checked_on, token, link_token, ip_hash, last_check_id)
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              WHERE (SELECT COUNT(*) FROM watches WHERE status = 'active') < ?
                AND (SELECT COUNT(*) FROM watches WHERE status = 'active' AND ip_hash IS ?) < ?`,
        args: [...values, limits.maxActive, w.ipHash ?? null, limits.maxPerIp],
      })
    : await db.execute({
        sql: `INSERT INTO watches (id, created_at, siren, label, invoice_amount_eur, due_on, last_checked_on, token, link_token, ip_hash, last_check_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: values,
      });
  if (r.rowsAffected !== 1) return null;
  return { id, siren: w.siren, label: w.label ?? null, invoiceAmountEur: w.invoiceAmountEur, dueOn: w.dueOn ?? null, lastCheckedOn: w.since, token, linkToken, telegramChatId: null };
}

export async function activeWatchesByIp(db: Client, ipHash: string): Promise<number> {
  const r = await db.execute({ sql: "SELECT COUNT(*) AS n FROM watches WHERE ip_hash = ? AND status = 'active'", args: [ipHash] });
  return Number(r.rows[0]?.n ?? 0);
}

export async function watchByToken(db: Client, token: string): Promise<WatchRow | null> {
  const r = await db.execute({ sql: "SELECT * FROM watches WHERE token = ?", args: [token] });
  return r.rows[0] ? toWatch(r.rows[0] as unknown as Record<string, unknown>) : null;
}

/** Links a chat once. The link token is single-use and a linked watch can't be redirected. */
export async function linkTelegram(db: Client, linkToken: string, chatId: string): Promise<WatchRow | null> {
  const found = await db.execute({ sql: "SELECT token FROM watches WHERE link_token = ? AND telegram_chat_id IS NULL", args: [linkToken] });
  const token = found.rows[0]?.token;
  if (typeof token !== "string") return null;
  const r = await db.execute({
    sql: "UPDATE watches SET telegram_chat_id = ?, link_token = NULL WHERE link_token = ? AND telegram_chat_id IS NULL",
    args: [chatId, linkToken],
  });
  return r.rowsAffected === 1 ? watchByToken(db, token) : null;
}

export async function watchEvents(db: Client, watchId: string) {
  const r = await db.execute({ sql: "SELECT at, kind, payload FROM watch_events WHERE watch_id = ? ORDER BY id DESC LIMIT 50", args: [watchId] });
  return r.rows.map((x) => ({ at: String(x.at), kind: String(x.kind), payload: JSON.parse(String(x.payload)) }));
}

export interface WatchDeps {
  db: Client;
  kite: KiteExecutor;
  payer: PayerRef;
  notifier: Notifier | null;
  /** Free lookup of the full gazette notice text (for the representative's name). */
  noticeText?: (noticeId: string) => Promise<string | null>;
  webUrl: string;
  today: string;
  /** Daily cap on house spending; a watch lookup is skipped rather than overspend. */
  houseDailyCapUsd?: number;
  /** When set, each watch runs on the SERV watch graph instead of the coded path below. */
  graph?: { client: GraphClient; id: string };
}

const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(n);

/** One pass over every active watch: buy the gazette changes since the last pass and alert on news. One failing watch never stops the others. */
export async function runWatches(d: WatchDeps): Promise<{ checked: number; alerts: number; failed: number; skipped: number }> {
  const rows = await d.db.execute("SELECT * FROM watches WHERE status = 'active'");
  let alerts = 0;
  let failed = 0;
  let skipped = 0;
  for (const raw of rows.rows) {
    const w = toWatch(raw as unknown as Record<string, unknown>);
    if (d.houseDailyCapUsd !== undefined && (await houseSpentLastDay(d.db)) + WATCH_LOOKUP.priceUsd > d.houseDailyCapUsd) {
      skipped++;
      await event(d.db, w.id, "skipped_budget", {}).catch(() => {});
      continue;
    }
    try {
      if (await (d.graph ? processWatchOnGraph(d, d.graph, w) : processWatch(d, w))) alerts++;
    } catch (e) {
      failed++;
      console.error(`watch ${w.id} failed`, e);
      await event(d.db, w.id, "error", { message: "watch_failed" }).catch(() => {});
    }
  }
  return { checked: rows.rows.length, alerts, failed, skipped };
}

/** Returns true when an alert was raised. */
async function processWatch(d: WatchDeps, w: WatchRow): Promise<boolean> {
  const url = WATCH_LOOKUP.url(w.siren, { since: w.lastCheckedOn });
  const res = await d.kite.execute({ url, idempotencyKey: `watch:${w.id}:${d.today}` }, d.payer);
  await insertReceipt(d.db, res.receipt, { watchId: w.id });
  if (res.receipt.status !== "settled") {
    await event(d.db, w.id, "lookup_failed", { code: res.receipt.refusalCode ?? res.receipt.status });
    return false;
  }
  const facts: Fact[] = parseSirenic("changements", res.body, { receiptId: res.receipt.id, fetchedAt: d.today });
  await d.db.execute({ sql: "UPDATE watches SET last_checked_on = ? WHERE id = ?", args: [d.today, w.id] });
  if (facts.length === 0) {
    await event(d.db, w.id, "no_change", { since: w.lastCheckedOn, costUsd: res.receipt.amountUsd });
    return false;
  }
  const derived = deriveFacts(facts, d.today);
  const floor = computeFloor(derived);
  const open = derived.find((f) => f.kind === "proceeding.open");
  const name = w.label ?? w.siren;
  let text: string;
  if (open) {
    const v = open.value as {
      category: string;
      publishedOn: string;
      judgmentDate: string | null;
      court: string | null;
      noticeId: string | null;
      cessationDate: string | null;
    };
    const deadline = claimDeadline(v.publishedOn);
    const fullText = v.noticeId && d.noticeText ? await d.noticeText(v.noticeId).catch(() => null) : null;
    const representative = fullText ? liquidatorFromNotice(fullText) : null;
    const draft = claimDraft({
      creditor: { name: "[your business]", address: "[your address]" },
      debtor: { name, siren: w.siren },
      amountEur: w.invoiceAmountEur,
      invoiceRefs: ["[invoice numbers]"],
      representative,
      court: v.court ?? "Tribunal de commerce",
      judgmentDate: v.judgmentDate,
      publishedOn: v.publishedOn,
    });
    const liquidation = v.category.includes("liquidation");
    text = [
      `${name}: ${liquidation ? "liquidation" : "insolvency proceeding"} opened (${v.court ?? "commercial court"}, published ${v.publishedOn}).`,
      v.cessationDate ? `The court dates their payment stop to ${v.cessationDate}.` : null,
      `You have ${eur(w.invoiceAmountEur)} outstanding. ${liquidation ? "Stop work now." : "Ask for prepayment on anything new."}`,
      `Declare your claim by ${deadline}${representative ? ` to ${representative.name} (${representative.role})` : ""}. Draft ready: ${d.webUrl}/watch/${w.token}`,
    ]
      .filter(Boolean)
      .join("\n");
    await event(d.db, w.id, "insolvency", { floor: floor.floor, deadline, representative, draft, notice: v });
  } else {
    text = `${name}: ${facts.length} new gazette notice${facts.length > 1 ? "s" : ""} since ${w.lastCheckedOn}. Re-check before the next invoice: ${d.webUrl}/watch/${w.token}`;
    await event(d.db, w.id, "notice", { notices: facts.map((f) => f.value) });
  }
  if (d.notifier && w.telegramChatId) {
    // A failed message must not lose the alert: it stays on the watch page.
    await d.notifier.send(w.telegramChatId, text).catch(async (e) => {
      console.error(`telegram send failed for watch ${w.id}`, e);
      await event(d.db, w.id, "notify_failed", {});
    });
  }
  return true;
}

interface WatchGraphOut {
  severity: "insolvency" | "closed" | "minor" | "none";
  alert: string | null;
  claim: { deadline: string; daysLeft: number; court: string | null; representative: string | null; letter: string } | null;
  newNotices: { publishedOn: string; family: string; category: string | null; kind: string }[];
}

/** Notices this watch has already reported, so the graph only alerts on news. */
async function knownNotices(db: Client, watchId: string) {
  const r = await db.execute({ sql: "SELECT payload FROM watch_events WHERE watch_id = ? AND kind IN ('insolvency','closed','notice')", args: [watchId] });
  return r.rows.flatMap((x) => {
    const p = JSON.parse(String(x.payload)) as { newNotices?: { publishedOn: string; family: string; category: string | null }[] };
    return (p.newNotices ?? []).map((n) => ({ publishedOn: n.publishedOn, family: n.family, category: n.category }));
  });
}

/** The watch on the SERV graph: the graph buys the gazette changes through our tool, sorts them in code, decides how serious they are, and drafts the alert and the claim. */
async function processWatchOnGraph(d: WatchDeps, g: { client: GraphClient; id: string }, w: WatchRow): Promise<boolean> {
  // The watched company and the last check date come from our database, never from the graph's arguments.
  const buy = async (siren: string): Promise<ChangesResult> => {
    if (siren !== w.siren) return { status: "failed", priceUsd: 0, txHash: null, notices: [] };
    const res = await d.kite.execute({ url: WATCH_LOOKUP.url(w.siren, { since: w.lastCheckedOn }), idempotencyKey: `watch:${w.id}:${d.today}` }, d.payer);
    await insertReceipt(d.db, res.receipt, { watchId: w.id });
    const base = { priceUsd: res.receipt.amountUsd, txHash: res.receipt.txHash };
    if (res.receipt.status !== "settled") return { ...base, status: res.receipt.status === "refused" ? "refused" : "failed", notices: [] };
    const facts = parseSirenic("changements", res.body, { receiptId: res.receipt.id, fetchedAt: d.today });
    const notices = changeNotices(facts);
    // The representative's name is only in the notice's full text, which is free to read.
    for (const [i, f] of facts.entries()) {
      const id = (f.value as { noticeId?: string | null })?.noticeId;
      if (notices[i]?.family === "procedure" && id && d.noticeText) {
        const text = await d.noticeText(id).catch(() => null);
        const rep = text ? liquidatorFromNotice(text) : null;
        if (rep) notices[i]!.representative = `${rep.name} (${rep.role})`;
      }
    }
    return { ...base, status: "settled", notices };
  };
  const input = {
    siren: w.siren,
    name: w.label ?? w.siren,
    invoice: { amountEur: w.invoiceAmountEur, dueOn: w.dueOn },
    knownNotices: await knownNotices(d.db, w.id),
    lastCheckedOn: w.lastCheckedOn,
    today: d.today,
  };
  const run: GraphRun<WatchGraphOut> = await runGraph<WatchGraphOut>(g.client, g.id, input, [buyChangesTool(buy)]);
  const out = run.output;
  const bought = run.toolCalls.find((c) => c.name === "buy_changes")?.result as ChangesResult | undefined;
  // An answer that never looked at the gazette is not an answer: the coded path checks this watch instead
  // (same idempotency key, so the record is not paid twice).
  if (!out || !bought) {
    await event(d.db, w.id, "graph_fallback", { reason: out ? "no_gazette_lookup" : "no_answer", graphId: g.id, runId: run.runId });
    return processWatch(d, w);
  }
  if (bought?.status === "settled") await d.db.execute({ sql: "UPDATE watches SET last_checked_on = ? WHERE id = ?", args: [d.today, w.id] });
  const meta = { graphId: g.id, runId: run.runId, ms: run.ms, costUsd: bought?.priceUsd ?? 0 };
  if (out.severity === "none" || !out.alert) {
    await event(d.db, w.id, bought?.status === "settled" ? "no_change" : "lookup_failed", { since: w.lastCheckedOn, ...meta });
    return false;
  }
  const kind = out.severity === "minor" ? "notice" : out.severity;
  await event(d.db, w.id, kind, { alert: out.alert, claim: out.claim, newNotices: out.newNotices, deadline: out.claim?.deadline ?? null, draft: out.claim?.letter ?? null, ...meta });
  if (d.notifier && w.telegramChatId) {
    const text = `${out.alert}\n${d.webUrl}/watch/${w.token}`;
    await d.notifier.send(w.telegramChatId, text).catch(async (e) => {
      console.error(`telegram send failed for watch ${w.id}`, e);
      await event(d.db, w.id, "notify_failed", {});
    });
  }
  return true;
}

async function event(db: Client, watchId: string, kind: string, payload: unknown) {
  await db.execute({
    sql: "INSERT INTO watch_events (watch_id, at, kind, payload) VALUES (?, ?, ?, ?)",
    args: [watchId, new Date().toISOString(), kind, JSON.stringify(payload)],
  });
}

/** BODACC open data, free: the full text of one notice, for the representative's name and address. */
export function bodaccNoticeText(f: typeof fetch = fetch) {
  return async (noticeId: string): Promise<string | null> => {
    const where = encodeURIComponent(`id='${noticeId.replace(/[^A-Za-z0-9]/g, "")}'`);
    const r = await f(
      `https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales/records?select=jugement&where=${where}&limit=1`,
    );
    if (!r.ok) return null;
    const body = (await r.json()) as { results?: { jugement?: string }[] };
    const j = body.results?.[0]?.jugement;
    if (!j) return null;
    try {
      return String((JSON.parse(j) as { complementJugement?: string }).complementJugement ?? "");
    } catch {
      return null;
    }
  };
}
