"use client";
import Link from "next/link";
import { quickAccessRows } from "../../shared/product-navigation";
import { getNavigationIconSrc } from "@/lib/navigation-icons";
import { FreeHomeBanners } from "./free-home-banners";
export function HomeFeatureGrid() {
  return (
    <section className="home-product-access">
      <nav aria-labelledby="home-quick-access-title">
        <h2 id="home-quick-access-title">Quick Access</h2>
        <div className="home-product-access__grid">
          {quickAccessRows.flat().map((item) => (
            <Link href={item.href} key={item.key}>
              <img src={getNavigationIconSrc(item.key)} width={36} height={36} alt="" />
              <span>{item.label}</span>
            </Link>
          ))}
        </div>
      </nav>
      <div className="home-quick-add">
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("clover:open-quick-transaction", {
                detail: { type: "expense" },
              }),
            )
          }
          className="button home-quick-add__expense"
        >
          − Add Expense
        </button>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("clover:open-quick-transaction", {
                detail: { type: "income" },
              }),
            )
          }
          className="button home-quick-add__income"
        >
          + Add Income
        </button>
      </div>
      <FreeHomeBanners />
    </section>
  );
}

export function HomeAddTransactionLink() {
  return <button type="button" className="button button-ghost dashboard-home__insight-strip-action"
    onClick={() => window.dispatchEvent(new CustomEvent("clover:open-quick-transaction", { detail: { type: "expense" } }))}>
    Add a transaction
  </button>;
}
