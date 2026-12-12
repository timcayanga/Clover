import { useEffect, useState, useRef } from "react";
import { Image, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useLocalSearchParams } from "expo-router";
import { apiBase } from "../src/api-base";
import {
  paymentOrigin,
  PAYMENT_TOKEN,
  GROUP_PAYMENT_TOKEN,
} from "../../shared/payment-request-links";
import { Body, Card, Notice, Screen, money } from "../src/ui";
import { PlanAction, PlanHeader } from "../src/plan-ui";
import { PaymentOptionMark } from "../src/payment-option-mark";
import { PublicGroupPaymentRequest } from "../src/public-group-payment-request";
type PublicRequest = {
  recipientName: string;
  payeeName?: string;
  billCurrency?: string;
  paymentProfiles?: NonNullable<PublicRequest["paymentProfile"]>[];
  amount: string;
  currency: string;
  status: string;
  note: string | null;
  bill: { title: string; billDate: string };
  items?: { description: string; amount: string }[];
  paymentProfile: {
    label: string;
    provider: string;
    accountName: string | null;
    accountNumber: string | null;
    qrImageData: string | null;
    routingCode?: string;
    qrPayload?: string;
  } | null;
};
export default function PaymentRequest() {
  const { token, origin } = useLocalSearchParams<{ token?: string; origin?: string }>();
  const requestOrigin = paymentOrigin(origin ?? apiBase());
  if (typeof token === "string" && GROUP_PAYMENT_TOKEN.test(token)) {
    return <PublicGroupPaymentRequest key={`${requestOrigin}:${token}`} token={token} origin={requestOrigin} />;
  }
  return <IndividualPaymentRequest token={token} requestOrigin={requestOrigin} />;
}

function IndividualPaymentRequest({ token, requestOrigin }: { token?: string; requestOrigin: string | null }) {
  const identity = `${requestOrigin}:${token}`;
  const latest = useRef(identity);
  latest.current = identity;
  const [request, setRequest] = useState<PublicRequest | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const valid =
    typeof token === "string" &&
    PAYMENT_TOKEN.test(token) &&
    Boolean(requestOrigin);
  useEffect(() => {
    setRequest(null);
    setError("");
    setBusy(false);
    if (!valid) {
      setError("This payment link is incomplete.");
      return;
    }
    let alive = true;
    const controller = new AbortController();
    fetch(`${requestOrigin}/api/split-bill-requests/${token}`, {
      signal: controller.signal,
    })
      .then(async (r) => {
        const p = await r.json();
        if (!r.ok) throw Error(p.error ?? "Payment request unavailable.");
        if (alive) setRequest(p.request);
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [token, valid, requestOrigin]);
  const report = async () => {
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch(
        `${requestOrigin}/api/split-bill-requests/${token}`,
        {
          method: "POST",
        },
      );
      const p = await r.json();
      if (!r.ok) throw Error(p.error ?? "Could not report payment.");
      if (latest.current !== identity) return;
      setRequest((q) =>
        q ? { ...q, status: p.status ?? "payment_reported" } : q,
      );
    } catch (e) {
      if (latest.current === identity)
        setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      if (latest.current === identity) setBusy(false);
    }
  };
  return (
    <Screen layout="dashboard">
      <PlanHeader title="Payment request" />
      <Body>No Clover account needed.</Body>
      {error ? <Notice>{error}</Notice> : null}
      {request ? (
        <Card>
          <Body muted={false}>{request.bill.title}</Body>
          <Body>
            Hi {request.recipientName}! {request.payeeName || "Your contact"} is
            requesting {money(request.amount, request.currency)}.
          </Body>
          <Body muted={false}>{money(request.amount, request.currency)}</Body>
          <Body>{request.bill.billDate.slice(0, 10)}</Body>
          {request.items?.map((item, i) => (
            <Body key={i}>
              {item.description} ·{" "}
              {money(item.amount, request.billCurrency || request.currency)}{" "}
              before splitting
            </Body>
          ))}
          {(
            request.paymentProfiles ??
            (request.paymentProfile ? [request.paymentProfile] : [])
          ).map((method, i) => (
            <View key={i}>
              <PaymentOptionMark
                provider={method.provider}
                identity={method}
                label={method.label}
              />
              <Body>{method.accountName}</Body>
              <Body>{method.accountNumber}</Body>
              {method.routingCode && <Body>{method.routingCode}</Body>}
              {method.qrPayload && <Body>{method.qrPayload}</Body>}
              {method.qrImageData ? (
                <Image
                  source={{ uri: method.qrImageData }}
                  style={{
                    width: 200,
                    height: 200,
                    alignSelf: "center",
                    backgroundColor: "white",
                  }}
                  resizeMode="contain"
                  accessibilityLabel="Payment QR code"
                />
              ) : null}
            </View>
          ))}
          {request.note ? <Body>{request.note}</Body> : null}
          {request.status === "requested" ? (
            <PlanAction
              title={busy ? "Reporting…" : "I’ve paid"}
              tone="primary"
              disabled={busy}
              onPress={() => void report()}
            />
          ) : (
            <Body>
              {request.status === "payment_reported"
                ? "Payment reported. The bill owner will confirm receipt."
                : request.status === "paid"
                  ? "Payment confirmed."
                  : "This request is no longer active."}
            </Body>
          )}
          <PlanAction
            title="View in browser"
            onPress={() =>
              void WebBrowser.openBrowserAsync(
                `${requestOrigin}/split-bill/request/${token}?browser=1`,
              )
            }
          />
        </Card>
      ) : !error ? (
        <Body>Loading your payment details…</Body>
      ) : null}
    </Screen>
  );
}
