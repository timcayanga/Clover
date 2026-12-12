"use client";

import { useRef, useState } from "react";
import {
  groupPaymentMessage,
  groupPaymentProfileIds,
  type GroupPaymentMessage,
  type GroupPaymentPreview,
} from "../../shared/group-payment-request";
import { paymentOptionLabel } from "../../shared/payment-request-amount";
import { formatSplitBillAmount } from "@/lib/split-bill";
import { PaymentRequestShareDialog } from "./payment-request-share-dialog";

export function SplitGroupPaymentRequest({ groupId }: { groupId: string }) {
  const endpoint = `/api/split-bill-groups/${encodeURIComponent(groupId)}/payment-requests`;
  const [preview, setPreview] = useState<GroupPaymentPreview>();
  const [people, setPeople] = useState<string[]>([]);
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState("");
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

  const currencies = [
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
        body: JSON.stringify({ snapshot: preview.snapshot, people, methods }),
      });
      const data: GroupPaymentMessage & { error?: string } =
        await response.json();
      if (response.status === 409) setRefresh(true);
      if (!response.ok)
        throw new Error(data.error || "Unable to prepare the group request.");
      setMessage(
        groupPaymentMessage(
          data,
          window.location.origin,
          formatSplitBillAmount,
        ),
      );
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
      <PaymentRequestShareDialog
        message={message}
        email=""
        group
        onClose={() => setMessage("")}
      />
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
          <fieldset className="split-payment-options" disabled={busy}>
            <legend>Choose who to request from</legend>
            {preview.people.map(({ key, name, totals }) => (
              <label key={key} className="split-payment-option">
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
                {name} ·{" "}
                {totals
                  .map(({ currency, cents }) =>
                    formatSplitBillAmount(cents / 100, currency),
                  )
                  .join(" + ")}
              </label>
            ))}
            {!preview.people.length && (
              <p>No outstanding shares you can request in this group.</p>
            )}
          </fieldset>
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
                <details className="split-payment-dropdown">
                  <summary>
                    {profiles
                      .filter(({ id }) => methods[currency].includes(id))
                      .map(({ label }) => label)
                      .join(", ") || "Choose payment methods"}
                  </summary>
                  <div className="split-payment-method-grid">
                    {profiles.map(({ id, provider, label }) => (
                      <label key={id} className="split-payment-option">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={methods[currency].includes(id)}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setChoices((previous) => {
                              const ids = groupPaymentProfileIds(
                                preview.profiles,
                                currency,
                                previous,
                              );
                              return {
                                ...previous,
                                [currency]: checked
                                  ? [...ids, id]
                                  : ids.filter((value) => value !== id),
                              };
                            });
                          }}
                        />
                        {paymentOptionLabel(provider, label)}
                      </label>
                    ))}
                    {!profiles.length && (
                      <p>
                        Add a {currency} payment option in Payments, then reload
                        balances.
                      </p>
                    )}
                  </div>
                </details>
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
                !people.length ||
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
