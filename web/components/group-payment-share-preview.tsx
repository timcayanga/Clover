"use client";

import {PaymentCardActions} from "./payment-card-actions";
import { useEffect, useRef } from "react";
import { planRows, groupPaymentMessage, groupPaymentPersonAnchor, type GroupPaymentMessage } from "../../shared/group-payment-request";
import { formatSplitBillAmount } from "@/lib/split-bill";
import { SplitBillEntityAvatar } from "./split-bill-entity-avatar";
import { GroupPaymentMethods } from "./group-payment-methods";

export function GroupPaymentSharePreview({ request, onClose }: { request: GroupPaymentMessage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();

  }, []);

  const message = () => groupPaymentMessage(request, window.location.origin, formatSplitBillAmount);
  return <dialog ref={dialog} className="split-request-share-dialog group-payment-preview" aria-labelledby="group-payment-preview-title" onCancel={onClose} onClose={onClose}>
    <h2 id="group-payment-preview-title">Your request is ready</h2>
    <p>The message includes the selected account details and a link to the breakdown. Share only with your group.</p>
    <div className="group-payment-overview">
      {request.plan && <><a href={request.groupPath} target="_blank" rel="noreferrer">View bill breakdown</a>
        {planRows(request.plan,formatSplitBillAmount).map((row,i)=><p key={i}>{row}</p>)}
        <p>Payment options for {request.plan.owner} only. Pay others directly.</p></>}
      {request.people.map(({ key, name, avatarUrl, totals }, index) => (
        <div className="group-payment-identity" key={key}>
          <SplitBillEntityAvatar name={name} avatarUrl={avatarUrl ?? null} />
          <a href={`${request.groupPath}#${groupPaymentPersonAnchor(index)}`} target="_blank" rel="noreferrer">{name}</a>
          <strong>{totals.map(({ cents, currency }) => formatSplitBillAmount(cents / 100, currency)).join(" + ")}</strong>
        </div>
      ))}
    </div>
    <GroupPaymentMethods options={request.paymentOptions ?? []} />
    {!request.plan && <p>Once you’ve sent your share, tap Paid next to your name on the page. Thanks!</p>}
    <details><summary>View message</summary><pre>{message()}</pre></details>
    <PaymentCardActions message={message()} methods={request.paymentOptions??[]} />
    <button type="button" className="button button-secondary" onClick={onClose}>Back to balances</button>
  </dialog>;
}
