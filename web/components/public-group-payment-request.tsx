"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { planBreakdown, groupOutstandingTotals, groupPaymentTable, type GroupPaymentBreakdown } from "../../shared/group-payment-request";
import { GROUP_PAYMENT_TOKEN } from "../../shared/payment-request-links";
import { formatSplitBillAmount } from "@/lib/split-bill";
import { GroupPaymentMethods } from "./group-payment-methods";
import { SplitBillEntityAvatar } from "./split-bill-entity-avatar";

export function PublicGroupPayment({ token, signedIn }: { token: string; signedIn: boolean }) {
  const [data, setData] = useState<GroupPaymentBreakdown>();
  const [error, setError] = useState("");
  const [reporting, setReporting] = useState("");
  const [confirming, setConfirming] = useState("");
  const endpoint = `/api/split-bill-group-requests/${encodeURIComponent(token)}`;
  const formInFlight = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(endpoint, { signal, cache: "no-store" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Group payment request unavailable.");
    if (!signal?.aborted) setData(result);
  }, [endpoint]);

  useEffect(() => {
    if (!GROUP_PAYMENT_TOKEN.test(token)) {
      setError("This group payment link is incomplete.");
      return;
    }
    const controller = new AbortController();
    void load(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError("Group payment request unavailable. Check the link or ask the sender for a new one.");
    });
    return () => controller.abort();
  }, [load, token]);

  const hasLoaded = Boolean(data);
  useEffect(() => {
    if (!hasLoaded) return;
    const target = window.location.hash.slice(1);
    if (/^person-[1-9]\d*$/.test(target)) document.getElementById(target)?.scrollIntoView({ block: "nearest" });
  }, [hasLoaded]);

  async function report(anchor: string) {
    if (formInFlight.current) return;
    formInFlight.current = true;
    setError("");
    setReporting(anchor);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person: anchor }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Couldn’t report payment.");
      setConfirming("");
      await load();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t report payment.");
    } finally {
      formInFlight.current = false;
      setReporting("");
    }
  }

  if(data?.plan) return <main className="split-bill-public-request group-payment-page">
    <section className="panel glass split-bill-public-request__card">
      <h1>{data.group}</h1>
      {planBreakdown(data.plan,formatSplitBillAmount).map((row,i)=><p key={i}>{row}</p>)}
      <GroupPaymentMethods options={data.paymentOptions}/>
    </section>
  </main>;
  return <main className="split-bill-public-request group-payment-page">
    <section className="panel glass split-bill-public-request__card">
      {!data ? <p role={error ? "alert" : "status"}>{error || "Loading group breakdown…"}</p> : <>
        <h1>{data.group}</h1>
        <p>See everyone’s share. After you send your payment, tap Paid next to your name.</p>
        {error && <p role="alert">{error}</p>}
        <div className="group-payment-table-scroll" tabIndex={0} aria-label="Group breakdown table">
          <table className="group-payment-table">
            <caption>Group breakdown</caption>
            <thead><tr>
              <th scope="col">Bill</th>
              {data.people.map(({ name, anchor }) => <th scope="col" key={anchor} id={anchor}>
                <a className="group-payment-column-person" href={`#${anchor}`}>
                  <SplitBillEntityAvatar name={name} avatarUrl={null} />
                  {name}
                </a>
              </th>)}
            </tr></thead>
            <tbody>
              {groupPaymentTable(data.people).map(({ key, title, items, shares }) => <tr key={key}>
                <th scope="row">{title}{items.size > 0 && <small>{[...items].join(" · ")}</small>}</th>
                {data.people.map(({ anchor }) => <td key={anchor}>
                  {shares.get(anchor)?.map((bill, index) => <div key={index}>
                    {formatSplitBillAmount(Number(bill.amount), bill.currency)}
                    {bill.status !== "requested" && <small>{bill.status === "paid" ? "Confirmed" : bill.status === "payment_reported" ? "Reported" : "Closed"}</small>}
                  </div>) ?? <span aria-label="No share">—</span>}
                </td>)}
              </tr>)}
            </tbody>
            <tfoot><tr>
              <th scope="row">Still to pay</th>
              {data.people.map(({ name, anchor, bills }) => {
                const totals = groupOutstandingTotals(bills);
                return <td key={anchor}>
                  {totals.length > 0 ? <>
                    <strong>{totals.map(({ currency, cents }) => formatSplitBillAmount(cents / 100, currency)).join(" + ")}</strong>
                    <button type="button" className="button button-primary button-small" aria-label={`Paid for ${name}`} disabled={!!reporting} onClick={() => setConfirming(anchor)}>Paid</button>
                  </> : bills.some(({ status }) => status === "payment_reported")
                    ? <small>Reported · awaiting confirmation</small>
                    : bills.every(({ status }) => status === "paid") ? <small>Confirmed</small> : null}
                </td>;
              })}
            </tr></tfoot>
          </table>
        </div>
        {confirming && <div className="group-payment-confirm">
          <span>Have you sent the full outstanding share for {data.people.find(({ anchor }) => anchor === confirming)?.name}?</span>
          <button type="button" className="button button-primary button-small" disabled={!!reporting} onClick={() => void report(confirming)}>{reporting ? "Reporting…" : "Yes, report payment"}</button>
          <button type="button" className="button button-secondary button-small" disabled={!!reporting} onClick={() => setConfirming("")}>Cancel</button>
        </div>}
        <GroupPaymentMethods options={data.paymentOptions} />
        {!signedIn && <div className="group-payment-clover-cta">
          <strong>Split your next bill with Clover</strong>
          <a className="button button-primary" href="/sign-up">Sign up for Clover</a>
          <a href="https://apps.apple.com/app/id6811711508">App Store</a>
          <a href="https://play.google.com/store/apps/details?id=ph.clover.app">Google Play</a>
        </div>}
      </>}
    </section>
  </main>;
}
