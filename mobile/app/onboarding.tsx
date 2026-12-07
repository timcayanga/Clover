import {
  AI_CONSENT_VERSION,
  ONBOARDING_TERMS_VERSION,
} from "../../shared/ai-consent";
import { SignupTrialSummary } from "../src/signup-trial-summary";
import { OnboardingPlanOffers } from "../src/onboarding-plan-offers";
import { onboardingCanConnect } from "../../shared/onboarding-upgrade";

import { Text } from "../src/app-text";
import { useEffect, useRef, useState } from "react";
import { router } from "expo-router";
import { Linking, Pressable, View } from "react-native";
import { useSession } from "../src/session";
import {
  Body,
  Button,
  Card,
  Heading,
  Notice,
  Screen,
  useTheme,
} from "../src/ui";

export default function Onboarding() {
  const session = useSession();
  const { colors } = useTheme();
  const [paidTier, setPaidTier] = useState(
    session.data?.entitlement.planTier ?? "free",
  );
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  useEffect(() => {
    if (session.data) setPaidTier(session.data.entitlement.planTier);
  }, [session.data?.entitlement.planTier]);
  const [accountMethod, setAccountMethod] = useState("upload");
  const saving = useRef(false);
  const enteredBeforeBootstrap = useRef(!session.data);
  const [currency, setCurrency] = useState("PHP");
  const [choosingCurrency, setChoosingCurrency] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [destination, setDestination] = useState<
    "file" | "camera" | "library" | "skip" | "connect" | "manual" | null
  >(null);
  useEffect(() => {
    if (destination !== null && session.data && !session.data.needsOnboarding)
      router.replace(
        destination === "connect" || destination === "manual"
          ? destination === "manual"
            ? { pathname: "/(tabs)/add", params: { entry: "manual" } }
            : {
                pathname: "/accounts",
                params: { add: "connect", onboarding: "1" },
              }
          : destination !== "skip"
            ? {
                pathname: "/(tabs)/add",
                params: { entry: `upload-${destination}`, picker: destination },
              }
            : "/(tabs)",
      );
  }, [destination, session.data]);
  useEffect(() => {
    if (
      enteredBeforeBootstrap.current &&
      session.data?.needsOnboarding === false &&
      !saving.current &&
      destination === null
    )
      router.replace("/(tabs)");
  }, [session.data, destination]);
  const currencyName =
    session.data?.currencyChoices?.find((option) => option.code === currency)
      ?.name ?? "Philippine Peso";
  const finish = async (
    upload: "file" | "camera" | "library" | "skip" | "connect" | "manual",
  ) => {
    if (saving.current) return;
    if (upload === "connect" && !onboardingCanConnect(paidTier)) {
      setAccountMethod("connect");
      return;
    }
    if (!session.data) {
      setError(
        session.error ||
          "Your account is connecting. Please try again in a moment.",
      );
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      await session.completeOnboarding({
        currency,
        locale: Intl.DateTimeFormat().resolvedOptions().locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setDestination(upload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to finish setup.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const [accepted, setAccepted] = useState(false);
  const [termsSaved, setTermsSaved] = useState(false);
  useEffect(() => {
    if (!session.data || session.demo || termsSaved) return;
    let active = true;
    session
      .request<{ termsAccepted?: boolean }>("settings/ai-consent")
      .then((status) => {
        if (active && status.termsAccepted) setTermsSaved(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [session.data, session.demo, session.request, termsSaved]);
  if (!termsSaved)
    return (
      <Screen>
        <Heading>Terms &amp; Conditions</Heading>
        <Body>
          Clover uses OpenAI to read files you choose and answer questions using
          relevant financial records. You can turn off cloud AI in Settings.
        </Body>
        <Button
          secondary
          title="Read the Terms & Conditions"
          onPress={() =>
            void Linking.openURL(
              "https://clover.ph/terms-of-service#automation",
            )
          }
        />
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: accepted }}
          onPress={() => setAccepted(!accepted)}
        >
          <Text style={{ color: colors.ink }}>
            {accepted ? "☑" : "☐"} I accept the Terms &amp; Conditions
          </Text>
        </Pressable>
        {error && <Notice>{error}</Notice>}
        <Button
          title="Continue"
          disabled={!accepted || busy || !session.data}
          onPress={async () => {
            setBusy(true);
            try {
              if (!session.demo)
                await session.request("settings/ai-consent", {
                  method: "POST",
                  body: JSON.stringify({
                    allow: true,
                    version: AI_CONSENT_VERSION,
                    termsVersion: ONBOARDING_TERMS_VERSION,
                  }),
                });
              setTermsSaved(true);
              setError("");
            } catch {
              setError("Unable to save acceptance. Please try again.");
            } finally {
              setBusy(false);
            }
          }}
        />
      </Screen>
    );
  const disabled = busy || checkoutBusy;
  const paid = onboardingCanConnect(paidTier);
  const title = {
    fontFamily: "Poppins-SemiBold",
    fontSize: 15,
    color: colors.ink,
  };
  const tile = {
    padding: 12,
    borderRadius: 14,
    minHeight: 76,
    backgroundColor: colors.bg,
    gap: 10,
  };
  return (
    <Screen>
      <Card>
        <Heading>Set up Clover</Heading>
        <View
          accessibilityRole="tablist"
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
        >
          {(["connect", "upload"] as const).map((method) => {
            const selected = accountMethod === method;
            const label =
              method === "connect" ? "Connect a bank" : "Upload documents";
            return (
              <Pressable
                key={method}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected, disabled }}
                disabled={disabled}
                onPress={() => setAccountMethod(method)}
                style={{
                  ...tile,
                  flex: 1,
                  backgroundColor: selected ? colors.pale : colors.bg,
                }}
              >
                <Text style={title}>{label}</Text>
                <Text style={{ fontSize: 12, color: colors.ink }}>
                  {method === "connect"
                    ? paid
                      ? "Automatic bank sync"
                      : "Plus or Pro"
                    : "Statements and receipts"}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add a transaction manually"
          disabled={disabled}
          onPress={() => void finish("manual")}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ ...title, fontSize: 14 }}>
            Add a transaction manually →
          </Text>
        </Pressable>
        {accountMethod === "upload" ? (
          <>
            <Text style={{ ...title, fontSize: 16 }}>
              Add a statement or receipt
            </Text>
            {(
              [
                ["library", "Photo library"],
                ["camera", "Take photo"],
                ["file", "Choose files"],
              ] as const
            ).map(([source, label]) => (
              <Pressable
                key={source}
                accessibilityRole="button"
                accessibilityLabel={label}
                disabled={disabled}
                onPress={() => void finish(source)}
                style={tile}
              >
                <Text style={title}>{label}</Text>
              </Pressable>
            ))}
          </>
        ) : paid ? (
          <Button
            title="Connect a bank"
            disabled={disabled}
            onPress={() => void finish("connect")}
          />
        ) : (
          <OnboardingPlanOffers
            embedded
            pending={checkoutPending}
            onPending={setCheckoutPending}
            onBusy={setCheckoutBusy}
            onVerified={(tier) => {
              setPaidTier(tier);
              setCheckoutPending(false);
              setCheckoutBusy(false);
            }}
          />
        )}
        <View style={{ ...tile, backgroundColor: colors.pale }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Default currency"
            accessibilityState={{ expanded: choosingCurrency }}
            disabled={disabled}
            onPress={() => setChoosingCurrency(!choosingCurrency)}
          >
            <Text style={{ ...title, fontSize: 14 }}>Default currency</Text>
            <Body>
              {currencyName} ({currency}) ﹀
            </Body>
          </Pressable>
          {choosingCurrency &&
            (
              session.data?.currencyChoices ?? [
                { code: "PHP", name: "Philippine Peso" },
              ]
            ).map((option) => (
              <Button
                key={option.code}
                title={option.name + " (" + option.code + ")"}
                secondary={option.code !== currency}
                onPress={() => {
                  setCurrency(option.code);
                  setChoosingCurrency(false);
                }}
              />
            ))}
        </View>
        {error ? <Notice>{error}</Notice> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Skip for now"
          disabled={disabled || currency.length !== 3}
          onPress={() => void finish("skip")}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text style={{ ...title, fontSize: 14 }}>Skip for now</Text>
        </Pressable>
      </Card>
      <SignupTrialSummary trial={session.data?.entitlement.trial} />
    </Screen>
  );
}
