"use client";
import { useEffect, useRef, useState } from "react";

export function ReferralCheckoutField({
  disabled = false,
  value,
  onChange,
  provider,
  planId,
}: {
  disabled?: boolean;
  value: string;
  onChange: (value: string) => void;
  provider: "paypal" | "paddle";
  planId: string;
}) {
  const checkRef = useRef<AbortController | null>(null);
  useEffect(() => {
    setTerms("");
    setChecking(false);
    return () => {
      checkRef.current?.abort();
      checkRef.current = null;
    };
  }, [value, provider, planId]);
  const [terms, setTerms] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("ref");
    if (code) onChange(code.trim().toUpperCase().slice(0, 64));
  }, [onChange]);
  return (
    <div style={{ marginBlock: 12 }}>
      <label style={{ display: "grid", gap: 6 }}>
        Referral code (optional)
        <input
          style={{ minHeight: 44, maxWidth: "100%" }}
          disabled={disabled}
          value={value}
          maxLength={64}
          autoCapitalize="characters"
          onChange={(e) => {
            onChange(e.target.value.toUpperCase());
            setTerms("");
          }}
          placeholder="Enter your friend’s code"
        />
      </label>
      <small>
        For eligible first paid purchases. Your referrer earns Plus time; your
        checkout price is unchanged.
      </small>
      {value && (
        <button
          type="button"
          disabled={disabled || checking}
          style={{ minHeight: 44 }}
          onClick={() => {
            if (checkRef.current) return;
            const controller = new AbortController();
            checkRef.current = controller;
            setChecking(true);
            void prepareCheckout(provider, planId, value, controller.signal)
              .then((r) => !controller.signal.aborted && setTerms(`Code is eligible. ${r.terms}`))
              .catch((e) => !controller.signal.aborted && setTerms(e.message))
              .finally(() => {
                if (checkRef.current !== controller) return;
                checkRef.current = null;
                setChecking(false);
              });
          }}
        >
          Check code & view terms
        </button>
      )}
      {terms && (
        <p role="status" style={{ whiteSpace: "pre-wrap" }}>
          {terms}
        </p>
      )}
    </div>
  );
}

export async function prepareCheckout(
  provider: "paypal" | "paddle",
  planId: string,
  code: string,
  signal?: AbortSignal,
) {
  const response = await fetch("/api/billing/referral-checkout", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, planId, code }),
  });
  const payload = await response.json();
  if (!response.ok || typeof payload?.checkoutId !== "string" || !payload.checkoutId)
    throw new Error(payload?.error ?? "Unable to prepare checkout.");
  return payload as {
    checkoutId: string;
    terms: string;
    referralApplied: boolean;
  };
}
