"use client";

import { useState } from "react";
import { useClerk } from "@clerk/nextjs";
import { clearAllWorkspaceCaches } from "@/lib/workspace-cache";
import { persistSelectedWorkspaceId } from "@/lib/workspace-selection";
import { signOutToLanding } from "@/lib/sign-out";
import { getNavigationIconSrc } from "@/lib/navigation-icons";

export function MoreSignOutButton() {
  const { signOut } = useClerk();
  const [busy, setBusy] = useState(false);

  const handleSignOut = () => {
    if (busy) {
      return;
    }

    setBusy(true);
    persistSelectedWorkspaceId("");
    clearAllWorkspaceCaches();
    void signOutToLanding(signOut).finally(() => setBusy(false));
  };

  return (
    <button className="clover-log-out more-page__log-out" type="button" onClick={handleSignOut} disabled={busy}>
      <img src={getNavigationIconSrc("signOut")} width={22} height={22} alt="" />
      <span>{busy ? "Logging out…" : "Log Out"}</span>
    </button>
  );
}
