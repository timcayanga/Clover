"use client";

import { getNavigationIconSrc, type NavigationIconName } from "@/lib/navigation-icons";
import { AnimatedTabs } from "./animated-tabs";
import { useCollectionSelection } from "./collection-navigation";

const icons: Record<string, NavigationIconName> = {
  Overview: "home", Expenses: "splitBills", Budgets: "budgeting", Goals: "goals",
  Recurring: "recurring", Contributions: "accounts", Activity: "transactions", People: "profile",
  Reports: "reports", Transactions: "transactions", Roadmap: "region", Progress: "investments",
  History: "review", Spending: "budgeting", Trends: "reports", Insights: "adviser",
  Portfolio: "accounts", Planner: "goals", Markets: "investments", Analysis: "search",
  "Planned Payments": "recurring", "Debt & Loans": "accounts", "Money Owed": "transactions",
  Installments: "review",
};

type Item = { key: string; label: string; badge?: string | null; locked?: boolean };
export function ProductTabs({ tabs, activeKey, onChange }: {
  tabs: Item[]; activeKey: string; onChange: (key: string) => void;
}) {
  return <AnimatedTabs className="split-bill-tabs product-tabs" activeKey={activeKey} onChange={onChange}
    tabs={tabs.map(tab => ({
      ...tab,
      icon: <img className="split-tab-icon" src={getNavigationIconSrc(icons[tab.label] ?? "categories")} alt="" width={18} height={18} />,
    }))} />;
}

const sections = {
  circles: ["Overview", "Expenses", "Budgets", "Goals", "Recurring", "Contributions", "Activity", "People"],
  goals: ["Overview", "Roadmap", "Progress", "History"],
  budgeting: ["Overview", "Reports", "Transactions"],
};

export function useCollectionTab(product: keyof typeof sections) {
  const [selection, select] = useCollectionSelection("tab");
  const labels = sections[product];
  const active = labels.find(label => label.toLowerCase() === selection?.toLowerCase()) ?? labels[0];
  return { active, select, labels };
}

export function CollectionTabs({ product }: { product: keyof typeof sections }) {
  const { active, select, labels } = useCollectionTab(product);
  return <ProductTabs tabs={labels.map(label => ({ label, key: label.toLowerCase() }))}
    activeKey={active.toLowerCase()} onChange={select} />;
}
