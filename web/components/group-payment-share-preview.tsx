"use client";

import { useEffect, useRef, useState } from "react";
import { planRows, groupPaymentMessage, groupPaymentPersonAnchor, type GroupPaymentMessage } from "../../shared/group-payment-request";
import { formatSplitBillAmount } from "@/lib/split-bill";
import { SplitBillEntityAvatar } from "./split-bill-entity-avatar";
import { GroupPaymentMethods } from "./group-payment-methods";

export function GroupPaymentSharePreview({ request, onClose }: { request: GroupPaymentMessage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState("");
  const [shareSupported, setShareSupported] = useState(true);

  useEffect(() => {
    dialog.current?.showModal();
    setShareSupported(typeof navigator.share === "function");
  }, []);

  const message = () => groupPaymentMessage(request, window.location.origin, formatSplitBillAmount);
  async function share() {
    try {
      await navigator.share({ title: request.group, text: message() });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setNotice("Sharing couldn’t open. You can copy the message instead.");
    }
  }

  return <dialog ref={dialog} className="split-request-share-dialog group-payment-preview" aria-labelledby="group-payment-preview-title" onCancel={onClose} onClose={onClose}>
    <h2 id="group-payment-preview-title">Your request is ready</h2>
    <p>Share this link in your group chat. Everyone on the link can see the selected breakdown and payment details.</p>
    <div className="group-payment-overview">
      {request.plan && <><a href={request.groupPath} target="_blank" rel="noreferrer">View bill breakdown</a>
        {planRows(request.plan,formatSplitBillAmount).map(row=><p key={row}>{row}</p>)}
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
    {shareSupported && <button type="button" className="button button-primary" onClick={() => void share()}>Share</button>}
    <button type="button" className="button button-secondary" onClick={async () => {
      try {
        await navigator.clipboard.writeText(message());
        setNotice("Message copied.");
      } catch {
        setNotice("Copy the message below.");
      }
    }}>Copy message</button>
    {notice && <p role="status">{notice}</p>}
    {notice === "Copy the message below." && <textarea readOnly value={message()} aria-label="Group payment message" onFocus={(event) => event.currentTarget.select()} />}
    <button type="button" className="button button-secondary" onClick={onClose}>Back to balances</button>
  </dialog>;
}
