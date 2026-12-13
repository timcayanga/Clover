import type { CSSProperties } from "react";

const icons: Record<string, string> = { Name: "name", Type: "type", Date: "date", Account: "account", Category: "category", Amount: "amount", Tags: "tags", Notes: "notes", Dates: "date", Accounts: "account", Categories: "category", Types: "type", Currency: "amount", Status: "type", Source: "notes", "Extraction confidence": "type" };

const detailIcons: Record<string, string> = {
  "Original description": "notes", Title: "name", Merchant: "name", Group: "account", Note: "notes", Repeats: "type",
  "Due date": "date", "Planned payment": "date", "Payment amount": "amount",
  "Total payments": "amount", "Payments already made": "amount",
  "Remind me": "date", Ends: "date", Reference: "notes", Payee: "name",
};

export function TransactionDetailLabel({ label }: { label: string }) {
  const icon = icons[label] ?? detailIcons[label];
  const mask = `url("/figma-icons/transaction-details/${icon}.svg")`;
  return <span className="transaction-detail-label">{label === "Warnings" ? <span className="warning-mark warning-mark--small" aria-hidden="true" /> : icon ? <span aria-hidden="true" className="transaction-detail-label__icon" style={{ maskImage: mask, WebkitMaskImage: mask } as CSSProperties} /> : null}{label}</span>;
}
