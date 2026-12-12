import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { PublicGroupPayment } from "@/components/public-group-payment-request";

export const metadata: Metadata = {
  title: "Group payment request | Clover",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function GroupPaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const [{ token }, { userId }] = await Promise.all([params, auth()]);
  return <PublicGroupPayment key={token} token={token} signedIn={Boolean(userId)} />;
}
