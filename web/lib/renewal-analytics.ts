import { createHash } from "node:crypto";
import { prisma } from "./prisma";
import { capturePostHogServerEvent } from "./analytics-server";

type Signal = {
  provider: "paddle" | "paypal" | "app_store" | "play_store";
  user: string;
  subscription: string;
  cycle: string;
  tier: string;
  at: number;
  kind: "attempt" | "failed" | "paid";
  failedAt?: number;
};
type Milestone = "billing_renewal_attempted" | "billing_payment_failed" | "billing_payment_recovered" | "billing_renewed";
const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const valid = (ms: number) => Number.isFinite(ms) && ms > 0 && ms <= Date.now() + 60_000;

// Serialize only one subscription. A payment retry is still the same billing
// cycle. A late failure can establish recovery, never undo a verified charge.
export async function recordRenewal(signal: Signal, capture = capturePostHogServerEvent) {
  const { provider, user, subscription, cycle, kind, tier, at } = signal;
  if (!user || !subscription || !cycle || !valid(at)) return;
  const series = hash(provider, user, subscription);
  const milestones = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${series}))`;
    const store = provider === "app_store" || provider === "play_store";
    let key = hash(series, cycle);
    const paidKey = kind === "paid" ? key : undefined;
    if (paidKey && store && await tx.renewalAnalyticsCycle.findUnique({ where: { paidKey } }))
      return { key, events: [] };
    let previous = await tx.renewalAnalyticsCycle.findUnique({ where: { key } });
    // A recovered store purchase can start later than the original expiration.
    // Only the latest unresolved issue on this exact product/chain is eligible.
    if (store && !previous && kind === "paid") {
      const latest = await tx.renewalAnalyticsCycle.findFirst({
        where: { series, attemptedAt: { lte: new Date(at), gte: new Date(at - 30 * 86400000) } },
        orderBy: { attemptedAt: "desc" },
      });
      if (latest?.failedAt && !latest.paidAt && latest.failedAt <= new Date(at)) {
        previous = latest;
        key = latest.key;
      }
    }
    const earned = new Map<Milestone, Date>();
    const time = new Date(at);
    const failure = kind === "failed" ? time :
      signal.failedAt && valid(signal.failedAt) && signal.failedAt <= at ? new Date(signal.failedAt) : null;
    const paidAt = previous?.paidAt ?? (kind === "paid" ? time : null);
    const failedAt = previous?.failedAt ?? (failure && (!paidAt || failure <= paidAt) ? failure : null);
    if (!previous) earned.set("billing_renewal_attempted", failedAt ?? time);
    if (failedAt && !previous?.failedAt) earned.set("billing_payment_failed", failedAt);
    if (paidAt && !previous?.paidAt) earned.set("billing_renewed", paidAt);
    if (failedAt && paidAt && failedAt <= paidAt && !(previous?.failedAt && previous.paidAt))
      earned.set("billing_payment_recovered", paidAt);
    if (earned.size) {
      await tx.renewalAnalyticsCycle.upsert({
        where: { key }, create: { key, series, paidKey, attemptedAt: failedAt ?? time, failedAt, paidAt },
        update: { paidKey, paidAt, failedAt },
      });
    }
    return { key, events: [...earned] };
  });
  await Promise.all(milestones.events.map(([event, date]) => capture(event, user, {
    billing_provider: provider, plan_tier: tier, renewal_schema_version: 1,
    renewal_cycle_key: milestones.key, payment_kind: "renewal",
    $insert_id: `renewal:${event}:${milestones.key}`,
  }, date)));
}

type Payload = Record<string, unknown>;
const obj = (value: unknown): Payload => value && typeof value === "object" ? value as Payload : {};
const str = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function paddleSignal(type: string, data: Payload, occurred: string, user: string, tier: string,
  priorEnd?: Date | null): Signal | undefined {
  const isTransaction = type.startsWith("transaction.");
  const at = Date.parse(occurred);
  const start = Date.parse(str(obj(isTransaction ? data.billing_period : data.current_billing_period).starts_at));
  if (!valid(start) || !valid(at)) return;
  const base = { provider: "paddle" as const, user, tier, at, cycle: String(start),
    subscription: str(isTransaction ? data.subscription_id : data.id) };
  if (!isTransaction) {
    if (type === "subscription.past_due" && data.status === "past_due")
      return { ...base, kind: "failed" };
    if (type === "subscription.updated" && data.status === "active" && priorEnd && Math.abs(+priorEnd - start) < 1000)
      return { ...base, kind: "attempt" };
    return;
  }
  if (data.origin !== "subscription_recurring") return;
  if (type === "transaction.payment_failed" || type === "transaction.past_due") return { ...base, kind: "failed" };
  if (type === "transaction.billed" || type === "transaction.ready") return { ...base, kind: "attempt" };
  if (type !== "transaction.completed" || data.status !== "completed") return;
  const payments = Array.isArray(data.payments) ? data.payments.map(obj) : [];
  if (!payments.some(p => p.status === "captured" && Number(p.amount) > 0 && Number.isFinite(Number(p.amount)))) return;
  const failedAt = payments.filter(p => p.status === "error" || p.status === "declined")
    .map(p => Date.parse(str(p.created_at))).filter(t => valid(t) && t <= at).sort((a,b) => a-b)[0];
  return { ...base, kind: "paid", failedAt };
}

// The prior verified sale anchors PayPal's next cycle. A first sale, approval
// or plan change cannot by itself establish a renewal.
export async function payPalRenewal(user: string, subscription: string, at: number, kind: "paid" | "failed", capture = capturePostHogServerEvent) {
  if (!valid(at)) return;
  const prior = await prisma.growthPayment.findFirst({
    where: { userId: user, subscriptionId: subscription, provider: "paypal", paidAt: { lt: new Date(at) }, reversedAt: null },
    orderBy: { paidAt: "desc" }, select: { id: true },
  });
  if (prior) await recordRenewal({ user, provider: "paypal", subscription, at, kind, cycle: prior.id, tier: "pro" }, capture);
}

// Some Paddle destinations forward subscription events only. A period change
// is a hint to look up the invoice, never payment evidence on its own.
export async function verifyPaddleInvoice(input: {
  subscription: string; start: Date; user: string; tier: string; price: string;
  apiKey: string; live: boolean; failedAt?: number;
}, read = fetch) {
  const url = new URL("/transactions", input.live ? "https://api.paddle.com" : "https://sandbox-api.paddle.com");
  url.search = new URLSearchParams({ subscription_id: input.subscription, origin: "subscription_recurring",
    status: "completed", per_page: "3" }).toString();
  const response = await read(url, { cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer " + input.apiKey }, signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error("Paddle invoice lookup unavailable");
  const payload = obj(await response.json());
  const matches = (Array.isArray(payload.data) ? payload.data : []).map(obj).filter(row =>
    row.subscription_id === input.subscription &&
    Date.parse(str(obj(row.billing_period).starts_at)) === +input.start &&
    Array.isArray(row.items) && row.items.some(item => obj(obj(item).price).id === input.price));
  if (matches.length !== 1) return;
  const invoice = matches[0];
  const signal = paddleSignal("transaction.completed", invoice, str(invoice.updated_at), input.user, input.tier);
  if (signal && input.failedAt && input.failedAt >= +input.start && input.failedAt <= signal.at)
    signal.failedAt = input.failedAt;
  return signal;
}
