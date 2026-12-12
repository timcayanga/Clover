import { useRef, useState } from "react";
import { Share, View } from "react-native";
import {
  groupPaymentMessage,
  groupPaymentProfileIds,
  type GroupPaymentMessage,
  type GroupPaymentPreview,
} from "../../shared/group-payment-request";
import { paymentOptionLabel } from "../../shared/payment-request-amount";
import { ApiError, apiBase } from "./api";
import { PlanAction } from "./plan-ui";
import { useSession } from "./session";
import { Body, Button, Card, Notice, money } from "./ui";

export function GroupPaymentRequest({ groupId }: { groupId: string }) {
  const session = useSession();
  const endpoint = `split-bill-groups/${encodeURIComponent(groupId)}/payment-requests?workspaceId=${encodeURIComponent(session.profileId)}`;
  const [preview, setPreview] = useState<GroupPaymentPreview>();
  const [people, setPeople] = useState<string[]>([]);
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy(true);
    try {
      const data = await session.request<GroupPaymentPreview>(
        endpoint,
        undefined,
        true,
      );
      setPreview(data);
      setPeople(data.people.map(({ key }) => key));
      setChoices({});
      setExpanded("");
      setRefresh(false);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Unable to load group balances.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const currencies = [
    ...new Set(
      preview?.people
        .filter(({ key }) => people.includes(key))
        .flatMap(({ totals }) => totals.map(({ currency }) => currency)),
    ),
  ];
  const methods = Object.fromEntries(
    currencies.map((code) => [
      code,
      groupPaymentProfileIds(preview?.profiles ?? [], code, choices),
    ]),
  );

  async function prepare() {
    if (!preview || inFlight.current) return;
    inFlight.current = true;
    setError("");
    setBusy(true);
    try {
      const data = await session.request<GroupPaymentMessage>(
        endpoint,
        {
          method: "POST",
          body: JSON.stringify({ snapshot: preview.snapshot, people, methods }),
        },
        true,
      );
      setMessage(
        groupPaymentMessage(data, apiBase(), (amount, currency) =>
          money(String(amount), currency),
        ),
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setRefresh(true);
      setError(
        error instanceof Error
          ? error.message
          : "Unable to prepare the group request.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function share() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await Share.share({ message });
    } catch {
      setError("Unable to open sharing. Try again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (session.demo) return null;
  if (!preview)
    return (
      <View>
        <Button
          title={busy ? "Loading balances…" : "Request from Group"}
          disabled={busy}
          onPress={() => void load()}
        />
        {error ? <Notice>{error}</Notice> : null}
      </View>
    );

  if (message)
    return (
      <Card>
        <Body muted={false}>Your request is ready</Body>
        <Body>
          This message includes personal payment links. Share it only in your
          group chat.
        </Body>
        <Body muted={false}>{message}</Body>
        {error ? <Notice>{error}</Notice> : null}
        <Button
          title="Choose messaging app"
          disabled={busy}
          onPress={() => void share()}
        />
        <PlanAction
          title="Back to balances"
          disabled={busy}
          onPress={() => {
            setMessage("");
            setError("");
          }}
        />
      </Card>
    );

  return (
    <Card>
      <Body muted={false}>Choose who to request from</Body>
      {preview.people.map(({ key, name, totals }) => (
        <PlanAction
          key={key}
          disabled={busy}
          title={`${people.includes(key) ? "✓ " : ""}${name} · ${totals.map(({ cents, currency }) => money(String(cents / 100), currency)).join(" + ")}`}
          onPress={() =>
            setPeople((previous) =>
              previous.includes(key)
                ? previous.filter((id) => id !== key)
                : [...previous, key],
            )
          }
        />
      ))}
      {!preview.people.length ? (
        <Body>No outstanding shares you can request in this group.</Body>
      ) : null}
      {preview.hasAdjustedRequests ? (
        <Body>
          Some existing requests need review in Bill Details because their
          balances changed.
        </Body>
      ) : null}
      {currencies.map((currency) => {
        const profiles = preview.profiles.filter(
          (profile) => profile.currency === currency,
        );
        return (
          <View key={currency}>
            <PlanAction
              title={`Payment options · ${currency} ⌄`}
              disabled={busy}
              onPress={() => setExpanded(expanded === currency ? "" : currency)}
            />
            <Body>
              {profiles
                .filter(({ id }) => methods[currency].includes(id))
                .map(({ label }) => label)
                .join(", ") || "Choose payment methods"}
            </Body>
            {expanded === currency &&
              profiles.map(({ id, provider, label }) => (
                <PlanAction
                  key={id}
                  disabled={busy}
                  title={`${methods[currency].includes(id) ? "✓ " : ""}${paymentOptionLabel(provider, label)}`}
                  onPress={() =>
                    setChoices((previous) => {
                      const ids = groupPaymentProfileIds(
                        preview.profiles,
                        currency,
                        previous,
                      );
                      return {
                        ...previous,
                        [currency]: ids.includes(id)
                          ? ids.filter((value) => value !== id)
                          : [...ids, id],
                      };
                    })
                  }
                />
              ))}
            {!profiles.length ? (
              <Body>
                Add a {currency} payment option in Payments, then reload
                balances.
              </Body>
            ) : null}
          </View>
        );
      })}
      {error ? <Notice>{error}</Notice> : null}
      <Button
        title={busy ? "Preparing…" : "Preview group message"}
        disabled={
          busy ||
          refresh ||
          !people.length ||
          currencies.some((code) => !methods[code].length)
        }
        onPress={() => void prepare()}
      />
      {refresh || currencies.some((code) => !methods[code].length) ? (
        <PlanAction
          title="Reload balances"
          disabled={busy}
          onPress={() => void load()}
        />
      ) : null}
      <PlanAction
        title="Cancel"
        disabled={busy}
        onPress={() => {
          setPreview(undefined);
          setError("");
        }}
      />
    </Card>
  );
}
