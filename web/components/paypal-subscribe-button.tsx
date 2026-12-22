"use client";

import Script from "next/script";
import { ReferralCheckoutField, prepareCheckout } from "./referral-checkout-field";
import { useEffect, useMemo, useRef, useState } from "react";
import { beginCheckoutPreparation, planFunnelProperties, type CheckoutPreparationReason, type PlanEntryPoint } from "../../shared/plan-funnel";
import { capturePostHogClientEvent } from "@/components/posthog-analytics";

declare global {
  interface Window {
    paypal?: {
      FUNDING?: {
        PAYPAL: string;
        CARD: string;
      };
      Buttons: (config: {
        fundingSource?: string;
        style?: {
          layout?: "vertical" | "horizontal";
          color?: "gold" | "blue" | "silver" | "white" | "black";
          shape?: "rect" | "pill";
          label?: "paypal" | "subscribe" | "pay";
          height?: number;
        };
        createSubscription: (_data: unknown, actions: { subscription: { create: (payload: { plan_id: string; custom_id?: string }) => Promise<string> } }) => Promise<string> | string;
        onApprove?: (_data: unknown, actions: unknown) => Promise<void> | void;
        onCancel?: () => void;
        onError?: (error: unknown) => void;
        onInit?: () => void;
      }) => { render: (target: HTMLElement | string) => Promise<void>; close?: () => void };
    };
  }
}

type PayPalSubscribeButtonProps = {
  clientId: string;
  planId: string;
  customId: string;
  buyerCountry?: string | null;
  className?: string;
  disabled?: boolean;
  label?: string;
  disabledMessage?: string;
  onStart?: () => void;
  entryPoint?: PlanEntryPoint;
  displayedCurrency?: string;
  displayPrice?: string;
  interval?: "monthly" | "annual";
  onApproved?: () => void;
  onCancelled?: () => void;
  fundingSource?: "paypal" | "card";
};

export function PayPalSubscribeButton({
  clientId,
  planId,
  customId,
  buyerCountry,
  className,
  disabled = false,
  label = "Subscribe", disabledMessage = "PayPal checkout is not configured for this environment yet.",
  onStart,
  entryPoint = "settings",
  displayedCurrency,
  displayPrice,
  interval,
  onApproved,
  onCancelled,
  fundingSource = "paypal",
}: PayPalSubscribeButtonProps) {
  const callbacks = useRef({ onStart, onApproved, onCancelled });
  callbacks.current = { onStart, onApproved, onCancelled };
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const checkoutAttemptRef = useRef<string | null>(null);
  const checkoutDialogRef = useRef<HTMLDialogElement>(null);
  const sessionRef = useRef<AbortController | null>(null);
  const closeDialog = () => {
    sessionRef.current?.abort();
    setCheckoutOpen(false);
    checkoutDialogRef.current?.close();
  };
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<{ close?: () => void } | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const [scriptFailed, setScriptFailed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [referralCode, setReferralCode] = useState("");

  useEffect(() => {
    if (window.paypal) {
      setScriptReady(true);
    }
  }, []);

  const scriptSrc = useMemo(() => {
    const params = new URLSearchParams({
      "client-id": clientId,
      vault: "true",
      intent: "subscription",
    });

    if (fundingSource === "card") {
      params.set("enable-funding", "card");
      params.set("disable-funding", "paypal");
    }

    if (buyerCountry) {
      params.set("buyer-country", buyerCountry);
    }

    return `https://www.paypal.com/sdk/js?${params.toString()}`;
  }, [buyerCountry, clientId, fundingSource]);

  useEffect(() => {
    if (!checkoutOpen || !scriptFailed || disabled) return;
    beginCheckoutPreparation(capturePostHogClientEvent, {
      ...planFunnelProperties(entryPoint, interval, displayedCurrency, "pro"),
      billing_provider: "paypal",
      plan_surface: entryPoint === "onboarding" ? "onboarding" : "settings",
    }).finish("provider_sdk_unavailable");
    setMessage("PayPal checkout could not load. Please try again later.");
  }, [checkoutOpen, scriptFailed, disabled, entryPoint, interval, displayedCurrency]);

  useEffect(() => {
    if (!checkoutOpen || !scriptReady || disabled || !containerRef.current || !window.paypal) {
      return;
    }

    const session = new AbortController();
    sessionRef.current = session;
    const { signal } = session;
    setMessage(null);

    const mount = async () => {
      try {
        instanceRef.current?.close?.();
      } catch {
        // Ignore stale renderer cleanup failures.
      }

      if (!containerRef.current) {
        return;
      }

      containerRef.current.innerHTML = "";

      const finishCheckout = (outcome: "provider_completed" | "canceled" | "failed") => {
        if (!checkoutAttemptRef.current) return;
        capturePostHogClientEvent("checkout_outcome", {
          billing_provider: "paypal", checkout_attempt_id: checkoutAttemptRef.current, checkout_outcome: outcome,
        });
        checkoutAttemptRef.current = null;
      };
      const buttons = window.paypal?.Buttons({
        fundingSource: fundingSource === "card" ? window.paypal?.FUNDING?.CARD : window.paypal?.FUNDING?.PAYPAL,
        style: {
          layout: "vertical",
          color: "white",
          shape: "pill",
          label: fundingSource === "card" ? "pay" : "subscribe",
          height: fundingSource === "card" ? 40 : 45,
        },
        createSubscription: async (_data, actions) => {
          signal.throwIfAborted();
          callbacks.current.onStart?.();
          capturePostHogClientEvent("billing_started", {
            billing_action: "create_subscription",
            funding_source: fundingSource,
          });
          const selection = {
            ...planFunnelProperties(entryPoint, interval, displayedCurrency, "pro"),
            billing_provider: "paypal",
            checkout_kind: "new_subscription",
            plan_surface: entryPoint === "onboarding" ? "onboarding" : "settings",
          };
          const preparation = beginCheckoutPreparation(capturePostHogClientEvent, selection);
          let step: CheckoutPreparationReason = "checkout_session_failed";
          try {
            const checkout = await prepareCheckout("paypal", planId, referralCode, signal);
            signal.throwIfAborted();
            step = "provider_handoff_failed";
            const subscriptionId = await actions.subscription.create({
              plan_id: planId,
              custom_id: checkout.checkoutId,
            });
            signal.throwIfAborted();
            checkoutAttemptRef.current = checkout.checkoutId;
            preparation.finish(undefined, checkout.checkoutId);
            capturePostHogClientEvent("checkout_started", {
              ...selection, checkout_attempt_id: checkout.checkoutId, checkout_preparation_id: preparation.id,
            });
            return subscriptionId;
          } catch (error) {
            preparation.finish(signal.aborted ? "user_canceled" : step);
            throw error;
          }
        },
        onApprove: async () => {
          if (signal.aborted) {
            return;
          }

          finishCheckout("provider_completed");
          setMessage("Subscription approved. Clover will confirm access once PayPal posts the webhook.");
          checkoutDialogRef.current?.close();
          setCheckoutOpen(false);
          callbacks.current.onApproved?.();
        },
        onCancel: () => {
          if (signal.aborted) {
            return;
          }

          finishCheckout("canceled");
          setMessage("Subscription checkout was cancelled.");
          checkoutDialogRef.current?.close();
          setCheckoutOpen(false);
          callbacks.current.onCancelled?.();
        },
        onError: (error) => {
          if (signal.aborted) {
            return;
          }

          finishCheckout("failed");
          setMessage(error instanceof Error ? error.message : "Unable to start PayPal checkout.");
        },
      });

      if (!buttons) throw new Error("PayPal checkout is not available right now.");

      instanceRef.current = buttons;
      await buttons.render(containerRef.current);
    };

    void mount().catch(() => {
      if (signal.aborted) return;
      beginCheckoutPreparation(capturePostHogClientEvent, {
        ...planFunnelProperties(entryPoint, interval, displayedCurrency, "pro"),
        billing_provider: "paypal",
        plan_surface: entryPoint === "onboarding" ? "onboarding" : "settings",
      }).finish("provider_sdk_unavailable");
      setMessage("PayPal checkout could not load. Please try again later.");
    });

    return () => {
      session.abort();
      if (sessionRef.current === session) sessionRef.current = null;
      try {
        instanceRef.current?.close?.();
      } catch {
        // Ignore stale renderer cleanup failures.
      }
      instanceRef.current = null;
      if (containerRef.current) {
        containerRef.current.innerHTML = "";
      }
    };
  }, [checkoutOpen, customId, disabled, fundingSource, planId, scriptReady, referralCode, entryPoint, interval, displayedCurrency]);

  return (
    <div className={className}>
      <button type="button" className="button button-primary" disabled={disabled} onClick={() => {checkoutDialogRef.current?.showModal();setCheckoutOpen(true);}}>{label}</button>
      <dialog ref={checkoutDialogRef} onCancel={closeDialog} className="clover-checkout-dialog" aria-label="PayPal checkout"><h2 style={{ borderInlineStart: "5px solid #50d8b5", paddingInlineStart: 10 }}>Subscribe to Plus</h2>
      {interval && <p>{displayPrice && <strong>{displayPrice} · </strong>}{interval === "annual" ? "Billed yearly" : "Billed monthly"}</p>}
      <ReferralCheckoutField value={referralCode} onChange={setReferralCode} provider="paypal" planId={planId} />
      <Script
        src={scriptSrc}
        strategy="afterInteractive"
        data-sdk-integration-source="button-factory"
        onLoad={() => { setScriptReady(true); setScriptFailed(false); }}
        onError={() => setScriptFailed(true)}
      />
      <div ref={containerRef} aria-live="polite" />
      <button type="button" className="button button-secondary" onClick={closeDialog}>Cancel</button>
      {message ? <p role="status">{message}</p> : null}
      {!scriptReady && !scriptFailed ? <p className="billing-helper">Loading PayPal checkout...</p> : null}
      </dialog>
      {!checkoutOpen && message ? <p className="billing-helper">{message}</p> : null}
      {disabled ? <p className="billing-helper">{disabledMessage}</p> : null}
    </div>
  );
}
