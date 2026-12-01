"use client";

import { useEffect, useMemo, useState } from "react";
import { PublicPaymentRequest } from "@/components/public-payment-request";
import { PAYMENT_TOKEN } from "../../../../../shared/payment-request-links";

export default function SharedBillRequests() {
  const [tokens, setTokens] = useState<string[] | null>(null);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const read = () => {
      const ids = [...new Set(window.location.hash.slice(1).split(","))];
      setIndex(0);
      setTokens(ids.every((id) => PAYMENT_TOKEN.test(id)) ? ids : []);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const requests = useMemo(
    () =>
      tokens?.map((token) => ({ token, params: Promise.resolve({ token }) })),
    [tokens],
  );
  if (!requests) return <p>Loading payment requests…</p>;
  if (!requests.length) return <p>This payment link is incomplete.</p>;
  const active = requests[index] ?? requests[0];
  return (
    <>
      <nav aria-label="Bill breakdowns">
        {requests.map(({ token }, i) => (
          <button
            key={token}
            className="button button-secondary"
            aria-pressed={i === index}
            onClick={() => setIndex(i)}
          >
            Bill {i + 1}
          </button>
        ))}
      </nav>
      <PublicPaymentRequest key={active.token} params={active.params} bundled />
    </>
  );
}
