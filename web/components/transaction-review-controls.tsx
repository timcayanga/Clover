"use client";

import { getTransactionReviewReasons, type TransactionReviewReasonInput } from "@/lib/transaction-review-reasons";

export function TransactionReviewContext({ reasons }: { reasons: string[] }) {
  if (!reasons.length) return null;
  return (
    <div className="transaction-drawer-review-status" aria-label="Transaction review context">
      {reasons.map((reason) => {
        const tone = reason === "Review similar transaction" ? "danger"
          : reason === "Ignored from totals" || reason === "Could not identify merchant" ? "neutral" : "warn";
        return (
          <span key={reason} className={`transaction-drawer-review-status__chip transaction-drawer-review-status__chip--${tone}`}>
            {reason}
          </span>
        );
      })}
    </div>
  );
}

type Props = {
  transaction: TransactionReviewReasonInput & { isExcluded: boolean };
  busy?: boolean;
  editing?: boolean;
  onToggle: () => void;
  onReview: () => void;
};

export function TransactionReviewControls({ transaction, busy, editing, onToggle, onReview }: Props) {
  const reasons = getTransactionReviewReasons(transaction);
  return <section className="transaction-review-controls" aria-label="Totals and review">
    <button className="button button-secondary button-small" type="button" disabled={busy}
      aria-pressed={transaction.isExcluded} onClick={onToggle}>
      {transaction.isExcluded ? "Include in totals" : "Ignore from totals"}
    </button>
    {!editing && reasons.length > 0 ? <div className="detail-warning-box">
      <strong>Review warning</strong>
      <ul>{reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
      <div className="detail-warning-actions">
        <button className="button button-primary button-small" type="button" disabled={busy} onClick={onReview}>Mark reviewed</button>
      </div>
    </div> : null}
  </section>;
}
