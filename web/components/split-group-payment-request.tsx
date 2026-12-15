"use client";

import { useRef, useState } from "react";
import {
  groupPaymentProfileIds, ownerCurrencies, planRows, requestPlan,
  type GroupPaymentMessage,
  type GroupPaymentPreview,
} from "../../shared/group-payment-request";
import { formatSplitBillAmount } from "@/lib/split-bill";
import { GroupPaymentSharePreview } from "./group-payment-share-preview";
import { GroupPaymentMethodMark } from "./group-payment-methods";
import { SplitBillEntityAvatar } from "./split-bill-entity-avatar";

export function SplitGroupPaymentRequest({ groupId }: { groupId: string }) {
  const endpoint = `/api/split-bill-groups/${encodeURIComponent(groupId)}/payment-requests`;
  const [source, setPreview] = useState<GroupPaymentPreview>();
  const [original,setOriginal] = useState(false);
  const base = source?.plan ?? (original ? source?.byBillPlan : undefined);
  const preview = source && {...source,plan:base ? requestPlan(base,original) : undefined};
  const [people, setPeople] = useState<string[]>([]);
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [prepared, setPrepared] = useState<GroupPaymentMessage>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint);
      const data: GroupPaymentPreview & { error?: string } =
        await response.json();
      if (!response.ok)
        throw new Error(data.error || "Unable to load group balances.");
      setOriginal(false);
      setPreview(data);
      setPeople(data.people.map(({ key }) => key));
      setChoices({});
      setRefresh(false);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Unable to load group balances.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const currencies = preview?.plan ? ownerCurrencies(preview.plan) : [
    ...new Set(
      preview?.people
        .filter(({ key }) => people.includes(key))
        .flatMap(({ totals }) => totals.map(({ currency }) => currency)),
    ),
  ];
  const methods = Object.fromEntries(
    currencies.map((code) => [
      code,
      groupPaymentProfileIds(preview?.profiles ?? [], code, choices),
    ]),
  );

  async function prepare() {
    if (!preview || inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot: preview.snapshot, people: preview.plan ? [] : people, fullPlan: !!preview.plan, original, methods }),
      });
      const data: GroupPaymentMessage & { error?: string } =
        await response.json();
      if (response.status === 409) setRefresh(true);
      if (!response.ok)
        throw new Error(data.error || "Unable to prepare the group request.");
      if (!data.groupPath) throw new Error("The share link wasn’t created. Try again.");
      setPrepared({ ...data, people: data.people.map((person) => ({
        ...person, avatarUrl: preview.people.find(({ key }) => key === person.key)?.avatarUrl,
      })) });
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Unable to prepare the group request.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="split-bill-payment-tools">
      {prepared && <GroupPaymentSharePreview request={prepared} onClose={() => setPrepared(undefined)} />}
      {!preview ? (
        <button
          className="button button-secondary button-small"
          type="button"
          disabled={busy}
          onClick={() => void load()}
        >
          {busy ? "Loading balances…" : "Request from group"}
        </button>
      ) : (
        <div className="split-bill-detail-modal__list">
          {(source?.plan || source?.byBillPlan) && <button type="button" aria-pressed={!original}
            className="button button-secondary button-small"
            disabled={busy || (!original && !!source.byBillPlan && people.length!==source.people.length)}
            onClick={()=>setOriginal(!original)}>{original ? "Simplify Debts" : "Simplify Debts ✓ · Show by bill"}</button>}
          {preview.plan ? <div className="split-bill-detail-modal__list">
            <strong>Who pays whom · {original ? "by bill" : "simplified"}</strong>
            {planRows(preview.plan,formatSplitBillAmount).map((row,i)=><p key={i}>{row}</p>)}
            {!preview.plan.transfers.length && <p>No payment needed after offsets.</p>}
            <p>The link includes all open bills and their items. Payment options apply only to {preview.plan.owner}.</p>
          </div> : <fieldset className="split-payment-options" disabled={busy}>
            <legend>Choose who to request from</legend>
            {preview.people.map(({ key, name, totals, avatarUrl }) => (
              <label key={key} className="group-payment-choice">
                <input
                  type="checkbox"
                  checked={people.includes(key)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setPeople((previous) =>
                      checked
                        ? [...previous, key]
                        : previous.filter((id) => id !== key),
                    );
                  }}
                />
                <SplitBillEntityAvatar name={name} avatarUrl={avatarUrl ?? null} />
                <strong>{name}</strong>
                <span className="group-payment-choice__amount">{totals
                  .map(({ currency, cents }) => formatSplitBillAmount(cents / 100, currency))
                  .join(" + ")}</span>
              </label>
            ))}
            {!preview.people.length && (
              <p>No outstanding shares you can request in this group.</p>
            )}
          </fieldset>}
          {preview.hasAdjustedRequests && (
            <p>
              Some existing requests need review in Bill Details because their
              balances changed.
            </p>
          )}
          {currencies.map((currency) => {
            const profiles = preview.profiles.filter(
              (profile) => profile.currency === currency,
            );
            return (
              <div key={currency} className="split-payment-field">
                <span className="split-payment-field__label">
                  Payment options · {currency}
                </span>
                <div className="split-payment-method-grid" aria-label={`${currency} payment options`}>
                    {profiles.map((option) => (
                      <label key={option.id} className="group-payment-choice">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={methods[currency].includes(option.id)}
                          onChange={() => setChoices((previous) => {
                            const ids = groupPaymentProfileIds(preview.profiles, currency, previous);
                            return { ...previous, [currency]: ids.includes(option.id)
                              ? ids.filter((id) => id !== option.id)
                              : [...ids, option.id] };
                          })}
                        />
                        <GroupPaymentMethodMark option={option} />
                      </label>
                    ))}
                    {!profiles.length && (
                      <p>
                        Add a {currency} payment option in Payments, then reload
                        balances.
                      </p>
                    )}
                </div>
              </div>
            );
          })}
          <div className="split-bill-detail-modal__actions">
            <button
              className="button button-primary button-small"
              type="button"
              disabled={
                busy ||
                refresh ||
                (preview.plan ? !preview.plan.transfers.length || preview.hasAdjustedRequests : !people.length) ||
                currencies.some((code) => !methods[code].length)
              }
              onClick={() => void prepare()}
            >
              {busy ? "Preparing…" : "Preview group message"}
            </button>
            <button
              className="button button-secondary button-small"
              type="button"
              disabled={busy}
              onClick={() => {
                setPreview(undefined);
                setError("");
              }}
            >
              Cancel
            </button>
            {(refresh || currencies.some((code) => !methods[code].length)) && (
              <button
                className="button button-secondary button-small"
                type="button"
                disabled={busy}
                onClick={() => void load()}
              >
                Reload balances
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="split-bill-editor__error">
          {error}
        </p>
      )}
    </section>
  );
}
