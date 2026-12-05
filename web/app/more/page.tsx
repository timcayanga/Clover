import Link from "next/link";
import { CloverShell } from "@/components/clover-shell";
import { MoreSignOutButton } from "@/components/more-sign-out-button";
import { ensureOnboardingAccess } from "@/lib/onboarding-access";
import { getNavigationIconSrc } from "@/lib/navigation-icons";
import { moreSections } from "../../../shared/product-navigation";

export const dynamic = "force-dynamic";

export default async function MorePage() {
  await ensureOnboardingAccess();

  return (
    <CloverShell active="more" title="More" mobileBackHref="/home">
      <div className="more-page">
        <div className="more-page__sections">
          {moreSections.map(({ title, items }) => (
            <section key={title} className="more-page__section">
              <h2 className="more-page__section-label">{title}</h2>
              <div className="more-page__links">
                {items.map(({ href, label, key }) => (
                  <Link key={key} className="more-page__link" href={href}>
                    <img className="more-page__link-icon-image" src={getNavigationIconSrc(key)} alt="" width={36} height={36} />
                    <span className="more-page__link-label">{label}</span>
                  </Link>
                ))}
              </div>
            </section>
          ))}
          <MoreSignOutButton />
        </div>
      </div>
    </CloverShell>
  );
}
