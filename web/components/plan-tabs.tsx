"use client";
import type { ReactNode } from "react";
import { useCollectionSelection } from "./collection-navigation";

export function PlanTabs({ tabs }: {
  tabs: { key: string; label: string; content: ReactNode }[];
}) {
  const [selection] = useCollectionSelection("tab");
  const active = tabs.find(tab => tab.key === selection?.toLowerCase()) ?? tabs[0];
  return tabs.map(tab => (
    <section key={tab.key} aria-label={tab.label} hidden={tab !== active}>
      {tab.content}
    </section>
  ));
}
