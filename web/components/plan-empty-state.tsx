import type { ReactNode } from "react";
import Link from "next/link";
import { CloverMascot } from "./clover-mascot";
import { getNavigationIconSrc } from "@/lib/navigation-icons";

export function PlanEmptyState({
  kind,
  title,
  children,
}: {
  kind: "budget" | "goal";
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="plan-presets mascot-empty-state">
      <CloverMascot pose={kind === "budget" ? "budget" : "savings"} />
      <h2>{title}</h2>
      <div className="mascot-empty-state__actions">
        {children}
        <Link
          className="button button-secondary plan-with-clover"
          href={{ pathname: "/adviser", query: { prompt: `Help me plan a ${kind}` } }}
        >
          <img src={getNavigationIconSrc("adviser")} alt="" width={24} height={24} />
          Plan with Clover
        </Link>
      </div>
    </section>
  );
}
