"use client";
import { ProductTabs } from "./product-tabs";
import { useMobileCreationRoute } from "@/lib/use-mobile-creation-route";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CloverShell } from "@/components/clover-shell";
import { CommitmentsPanel } from "@/components/commitments-panel";
import { ContextualAskClover } from "@/components/contextual-ask-clover";
import { MOBILE_LAYOUT_MEDIA_QUERY } from "@/lib/responsive-layout";

type RecurringPageClientProps = {
  workspaceId: string;
  commitments: Parameters<typeof CommitmentsPanel>[0]["commitments"];
  recurringPatterns: Parameters<typeof CommitmentsPanel>[0]["recurringPatterns"];
  plannedPaymentSuggestions: Parameters<typeof CommitmentsPanel>[0]["plannedPaymentSuggestions"];
  accounts: Parameters<typeof CommitmentsPanel>[0]["accounts"];
  categoryOptions: Parameters<typeof CommitmentsPanel>[0]["categoryOptions"];
  transactions: Parameters<typeof CommitmentsPanel>[0]["transactions"];
  planTier: "free" | "pro" | "premium";
  initialTab?: RecurringTab;
  initialAddOpen?: boolean;
  initialCommitmentId?: string;
};

export type RecurringTab = "overview" | "planned" | "debt" | "owed" | "installments";
type RecurringAddKind = "planned_payment" | "debt" | "receivable" | "reminder";

const recurringTabs: Array<{ id: RecurringTab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "planned", label: "Planned Payments" },
  { id: "debt", label: "Debt & Loans" },
  { id: "owed", label: "Money Owed" },
  { id: "installments", label: "Installments" },
];

const addKindForTab = (tab: RecurringTab): RecurringAddKind => {
  switch (tab) {
    case "debt":
      return "debt";
    case "owed":
      return "receivable";
    case "installments":
      return "reminder";
    default:
      return "planned_payment";
  }
};

const addButtonIconStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
} as const;

const addButtonSvgStyle = {
  display: "block",
  width: 13,
  height: 13,
} as const;

export function RecurringPageClient({
  workspaceId,
  commitments,
  recurringPatterns,
  plannedPaymentSuggestions,
  accounts,
  categoryOptions,
  transactions,
  planTier,
  initialTab = "overview",
  initialAddOpen = false,
  initialCommitmentId,
}: RecurringPageClientProps) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(initialAddOpen);
  const mobileCreation = useMobileCreationRoute(addOpen, setAddOpen, "/recurring");
  const [activeTab, setActiveTab] = useState<RecurringTab>(initialTab);
  const [addKind, setAddKind] = useState<RecurringAddKind>(addKindForTab(initialTab));

  useEffect(() => {
    document.body.toggleAttribute("data-clover-page-modal", addOpen);

    return () => {
      document.body.removeAttribute("data-clover-page-modal");
    };
  }, [addOpen]);

  useEffect(() => {
    if (!initialAddOpen) {
      return;
    }

    setAddOpen(true);
  }, [initialAddOpen]);

  useEffect(() => {
    const handleOpenAdd = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: RecurringAddKind }>).detail;
      if (detail?.kind) {
        setAddKind(detail.kind);
      }
      setAddOpen(true);
      if (window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches) return;
      const query = new URLSearchParams(window.location.search);
      query.set("add", "1");
      window.history.replaceState({}, "", `${window.location.pathname}?${query.toString()}`);
    };

    window.addEventListener("clover:open-recurring-add", handleOpenAdd);
    return () => {
      window.removeEventListener("clover:open-recurring-add", handleOpenAdd);
    };
  }, []);

  const openAddModal = () => {
    setAddKind(addKindForTab(activeTab));
    setAddOpen(true);
    if (window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches) return;
    const query = new URLSearchParams(window.location.search);
    query.set("add", "1");
    window.history.replaceState({}, "", `${window.location.pathname}?${query.toString()}`);
  };

  const closeAddModal = () => {
    setAddOpen(false);
    if (window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches) return;
    const query = new URLSearchParams(window.location.search);
    query.delete("add");
    const suffix = query.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${suffix ? `?${suffix}` : ""}`);
  };

  const selectTab = (tab: RecurringTab) => {
    setActiveTab(tab);
    if (window.location.search || window.location.hash) {
      window.history.replaceState({}, "", "/recurring");
    }
  };

  const recurringHeader = <ProductTabs activeKey={activeTab}
    onChange={key => selectTab(key as RecurringTab)}
    tabs={recurringTabs.map(({ id, label }) => ({ key: id, label }))} />;

  return (
    <CloverShell
      active="recurring"
      title={mobileCreation ? "Add Recurring" : "Recurring"}
      titleAddon={mobileCreation ? undefined : recurringHeader}
      mobileSubheader={mobileCreation ? undefined : recurringHeader}
      mobileLeadingAction={<ContextualAskClover context="recurring" planTier={planTier} />}
      actions={!mobileCreation ? (
        <div className="recurring-shell-actions">
          <span className="recurring-desktop-adviser"><ContextualAskClover context="recurring" planTier={planTier} /></span>
          <button
            type="button"
            className="button button-primary button-small recurring-topbar-add transactions-action-button"
            aria-label="Add recurring"
            onClick={openAddModal}
          >
            <span className="button-icon" aria-hidden="true" style={addButtonIconStyle}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={addButtonSvgStyle}>
                <path d="M12 5v14" />
                <path d="M5 12h14" />
              </svg>
            </span>
            <span>Add Recurring</span>
            <span className="button-icon" aria-hidden="true" style={addButtonIconStyle}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={addButtonSvgStyle}>
                <path d="M8 10l4 4 4-4" />
              </svg>
            </span>
          </button>
        </div>
      ) : undefined}
    >
      <div className="recurring-page__stack">
        <CommitmentsPanel
          workspaceId={workspaceId}
          commitments={commitments}
          recurringPatterns={recurringPatterns}
          plannedPaymentSuggestions={plannedPaymentSuggestions}
          accounts={accounts}
          categoryOptions={categoryOptions}
          transactions={transactions}
          activeTab={activeTab}
          initialCommitmentId={initialCommitmentId}
          initialKind={addKind}
          showAddModal={addOpen}
          creationPage={mobileCreation}
          onCloseAdd={closeAddModal}
        />
      </div>
    </CloverShell>
  );
}
