import { useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import {
  groupPaymentMessage,
  groupPaymentProfileIds, ownerCurrencies, planRows, requestPlan,
  groupPaymentPersonAnchor,
  type GroupPaymentMessage,
  type GroupPaymentPreview,
} from "../../shared/group-payment-request";
import { sharePayment,shareQR } from "./payment-share";
import { Text } from "./app-text";
import { GroupPaymentMethods } from "./group-payment-methods";
import { PaymentOptionMark } from "./payment-option-mark";
import { PersonAvatar } from "./person-avatar";
import { Ionicons } from "@expo/vector-icons";
import { ApiError, apiBase } from "./api";
import { PlanAction } from "./plan-ui";
import { useSession } from "./session";
import { Body, Button, Card, Notice, money, useTheme } from "./ui";

export function GroupPaymentRequest({ groupId,label="Request from Group" }: { groupId: string;label?:string }) {
  const session = useSession();
  const { colors } = useTheme();
  const endpoint = `split-bill-groups/${encodeURIComponent(groupId)}/payment-requests?workspaceId=${encodeURIComponent(session.profileId)}`;
  const [source, setPreview] = useState<GroupPaymentPreview>();
  const [original,setOriginal] = useState(false);
  const base = source?.plan ?? (original ? source?.byBillPlan : undefined);
  const preview = source && {...source,plan:base ? requestPlan(base,original) : undefined};
  const [people, setPeople] = useState<string[]>([]);
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [prepared, setPrepared] = useState<GroupPaymentMessage>();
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
      setOriginal(false);
      setPreview(data);
      setPeople(data.people.map(({ key }) => key));
      setChoices({});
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

  const currencies = preview?.plan ? ownerCurrencies(preview.plan) : [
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
          body: JSON.stringify({ snapshot: preview.snapshot, people: preview.plan ? [] : people, fullPlan: !!preview.plan, original, methods }),
        },
        true,
      );
      setPrepared({ ...data, people: data.people.map((person) => ({
        ...person, avatarUrl: preview.people.find(({ key }) => key === person.key)?.avatarUrl,
      })) });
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

  const message = prepared ? groupPaymentMessage(prepared, apiBase(), (amount, currency) => money(String(amount), currency)) : "";
  async function share() {
    if (!prepared || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await sharePayment(message,prepared.paymentOptions);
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
          title={busy ? "Loading balances…" : label}
          disabled={busy}
          onPress={() => void load()}
        />
        {error ? <Notice>{error}</Notice> : null}
      </View>
    );

  if (prepared)
    return (
      <Card>
        <Body muted={false}>Your request is ready</Body>
        <Body>Sharing includes the selected account details and a link to the breakdown. Share only with your group.</Body>
        {prepared.plan && planRows(prepared.plan,(a,c)=>money(String(a),c)).map((row,i)=><Body key={i}>{row}</Body>)}
        {prepared.plan && <Body>Payment options for {prepared.plan.owner} only. Pay others directly.</Body>}
        {prepared.plan && prepared.groupPath && <PlanAction title="View bill breakdown" onPress={()=>void Linking.openURL(apiBase()+prepared.groupPath).catch(()=>setError("Couldn’t open the group breakdown."))}/>}
        {prepared.people.map(({ key, name, avatarUrl, totals }, index) => (
          <Pressable key={key} accessibilityRole="link" accessibilityLabel={`View ${name}’s group breakdown`}
            disabled={!prepared.groupPath}
            onPress={() => void Linking.openURL(`${apiBase()}${prepared.groupPath}#${groupPaymentPersonAnchor(index)}`).catch(() => setError("Couldn’t open the group breakdown."))}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}>
            <PersonAvatar name={name} imageUrl={avatarUrl} />
            <Body muted={false}>{name} · {totals.map(({ cents, currency }) => money(String(cents / 100), currency)).join(" + ")}</Body>
          </Pressable>
        ))}
        <GroupPaymentMethods options={prepared.paymentOptions ?? []} />
        {prepared.paymentOptions?.map(p=>p.qrImageData && <PlanAction key={p.id} title={"Share "+p.label+" QR"} onPress={()=>void shareQR(p.qrImageData!).catch(()=>setError("Unable to share QR code."))}/>)}
        <Body muted={false}>Message · hold to copy</Body>
        <Text selectable style={{color:colors.ink}}>{message}</Text>
        {!prepared.plan && <Body>Once you’ve sent your share, tap Paid next to your name on the page. Thanks!</Body>}
        {error ? <Notice>{error}</Notice> : null}
        <Button
          title="Share"
          disabled={busy}
          onPress={() => void share()}
        />
        <PlanAction
          title="Back to balances"
          disabled={busy}
          onPress={() => {
            setPrepared(undefined);
            setError("");
          }}
        />
      </Card>
    );

  return (
    <Card>
      {(source?.plan || source?.byBillPlan) && <PlanAction
        title={original ? "Simplify Debts" : "Simplify Debts ✓ · Show by bill"}
        disabled={busy || (!original && !!source.byBillPlan && people.length!==source.people.length)}
        onPress={()=>setOriginal(!original)}/>}
      {preview.plan ? <>
        <Body muted={false}>Who pays whom · {original ? "by bill" : "simplified"}</Body>
        {planRows(preview.plan,(a,c)=>money(String(a),c)).map((row,i)=><Body key={i}>{row}</Body>)}
        {!preview.plan.transfers.length && <Body>No payment needed after offsets.</Body>}
        <Body>The link includes all open bills and their items. Payment options apply only to {preview.plan.owner}.</Body>
      </> : <>
      <Body muted={false}>Choose who to request from</Body>
      {preview.people.map(({ key, name, avatarUrl, totals }) => (
        <Pressable key={key} accessibilityRole="checkbox" accessibilityState={{ checked: people.includes(key), disabled: busy }}
          disabled={busy} style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 }}
          onPress={() => setPeople((previous) => previous.includes(key) ? previous.filter((id) => id !== key) : [...previous, key])}>
          <Ionicons name={people.includes(key) ? "checkbox" : "square-outline"} size={22} color={people.includes(key) ? "#03A8C0" : colors.ink} />
          <PersonAvatar name={name} imageUrl={avatarUrl} />
          <View style={{ flex: 1 }}>
            <Body muted={false}>{name}</Body>
            <Body>{totals.map(({ cents, currency }) => money(String(cents / 100), currency)).join(" + ")}</Body>
          </View>
        </Pressable>
      ))}
      {!preview.people.length ? (
        <Body>No outstanding shares you can request in this group.</Body>
      ) : null}
      </>}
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
          <View key={currency} style={{ gap: 8 }}>
            <Body muted={false}>Payment options · {currency}</Body>
            {profiles.map((option) => (
              <Pressable key={option.id} accessibilityRole="checkbox" accessibilityState={{ checked: methods[currency].includes(option.id), disabled: busy }} disabled={busy}
                onPress={() => setChoices((previous) => {
                  const ids = groupPaymentProfileIds(preview.profiles, currency, previous);
                  return { ...previous, [currency]: ids.includes(option.id) ? ids.filter((id) => id !== option.id) : [...ids, option.id] };
                })}>
                <PaymentOptionMark provider={option.provider} label={option.label} selected={methods[currency].includes(option.id)} identity={option} />
              </Pressable>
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
          (preview.plan ? !preview.plan.transfers.length || preview.hasAdjustedRequests : !people.length) ||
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
