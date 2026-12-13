import * as Crypto from 'expo-crypto';
import { runBankHostedSession } from '../../shared/bank-hosted-session';
import { bankElapsed } from '../../shared/bank-stage-measurements';
import { useBankVisibleStage } from './use-bank-visible-stage';
import { LinearGradient } from "expo-linear-gradient";
import { bankLinkPresentation, bankSyncDate, type BankLinkCard } from "../../shared/bank-link-presentation";
import { accountCardPalette } from "../../shared/visual-identity";
import { telemetry } from "../../shared/analytics";
import type { BankLinkPreview } from "../../shared/bank-link-preview";
import { SignupTrialSummary } from "./signup-trial-summary";
import { ResourceUpgradeNotice } from "./contextual-upgrade";
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import type { FinverseBankOption } from "../../shared/finverse-bank-options";
import { FinversePendingChip } from "./finverse-pending-chip";
import type { PendingBankConnection } from "../../shared/finverse-pending";
import { BankLogo, FinverseBankPicker } from "./finverse-bank-picker";
import { ActivityIndicator, Platform, Pressable, View } from "react-native";
import { router, useIsFocused } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Text } from "./app-text";
import { money, Body, Button, Field, Heading, Notice, useTheme } from "./ui";
import { ApiError } from "./api";
import { useSession } from "./session";

function bankErrorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : fallback;
  const code = error instanceof ApiError ? error.data?.code : undefined;
  return typeof code === "string" ? `${message} Error code ${code}` : message;
}

type Bank = { id: string; name: string; reserved?: boolean; existingAccountName?: string | null; suggestedAccountId?:string|null; candidates?:{id:string;name:string;last4:string|null}[] };
type SyncResult = { syncAttemptId?:string;attemptId?:string; status: string; message?: string; linkUrl?: string; connectionId?: string; remaining?: number; accounts?: Bank[]; transactions?: { imported: number }; preview?: BankLinkPreview | null; error?: string };
export function FinverseConnect({ onSynced, callbackConnection, mode = "connect", accountId }: { onSynced: () => void; callbackConnection?: string; mode?: "connect" | "sync"; accountId?: string }) {
  const session = useSession();
  const isFocused = useIsFocused();
  const previewNode = useRef<ComponentRef<typeof View>>(null);
  const selectionNode=useRef<ComponentRef<typeof View>>(null);
  const selectionVisible=useRef<{key:string;at:number}|null>(null);
  const { colors } = useTheme();
  const [access, setAccess] = useState<{ profileId: string; upgradeRequired: boolean } | null>(null);
  const allowed = access?.profileId === session.profileId && !access.upgradeRequired;
  const [banksLoaded, setBanksLoaded] = useState(false);
  const [banks, setBanks] = useState<FinverseBankOption[]>([]);
  const [linked,setLinked] = useState<BankLinkCard[]>([]);
  const [pending,setPending] = useState<PendingBankConnection[]>([]);
  const [reconnectRequired,setReconnectRequired] = useState(false);
  const [preview, setPreview] = useState<{ profileId: string; connectionId: string; row: BankLinkPreview;syncAttemptId?:string;attemptId?:string;receivedAt:number;requestedAt:number } | null>(null);
  const [progressOpen,setProgressOpen] = useState(false);
  const [connectionsLoaded,setConnectionsLoaded] = useState(false);
  const [connectionsError,setConnectionsError] = useState("");
  const [bankMessage, setBankMessage] = useState("Loading banks…");
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [unlinkId, setUnlinkId] = useState<string | null>(null);
  const [retrySync, setRetrySync] = useState<{ id?: string; accountIds?: string[]; refresh?:boolean } | null>(null);
  const [connection, setConnection] = useState(callbackConnection);
  const [cancelling, setCancelling] = useState(false);
  const [selection, setSelection] = useState<{ accounts: Bank[]; remaining: number; connectionId: string;syncAttemptId?:string;attemptId?:string;receivedAt:number;requestedAt:number } | null>(null);
  const [mappings,setMappings]=useState<Record<string,string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const active = useRef(true);
  const action = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const requestRef = useRef(session.request); requestRef.current = session.request;
  const refreshRef = useRef(session.refresh); refreshRef.current = session.refresh;
  const syncedRef = useRef(onSynced); syncedRef.current = onSynced;
  useEffect(() => { active.current = true; return () => { active.current = false; abortRef.current?.abort(); }; }, []);
  useEffect(() => {
    if (mode === "sync" && accountId) return;
    const controller = new AbortController();
    setBanksLoaded(false);
    setBanks([]); setBankMessage("Loading banks…");
    if (session.demo) { setBankMessage("Sign in to connect your bank. Demo mode does not access bank accounts."); return; }
    void requestRef.current<{ banks: FinverseBankOption[]; mode?: string; message?: string; upgradeRequired?: boolean }>(`finverse/institutions?view=picker&workspaceId=${encodeURIComponent(session.profileId)}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setBanksLoaded(true); setBanks(data.banks); setBankMessage(data.message || (data.banks.length ? "" : "No banks are available right now. Use Manual or Upload.")); } })
      .catch(error => { if (!controller.signal.aborted) setBankMessage(error.message || "Unable to load banks."); });
    return () => controller.abort();
  }, [session.demo, session.profileId, revision, mode, accountId]);
  useEffect(()=>{
    setAccess(null);
    const controller=new AbortController();setConnectionsLoaded(false);setConnectionsError("");setLinked([]);
    if(session.demo){setConnectionsLoaded(true);return;}
    void requestRef.current<{accounts:typeof linked;pending:typeof pending;upgradeRequired:boolean}>(`finverse/connections?view=picker&workspaceId=${encodeURIComponent(session.profileId)}`,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted){setLinked(data.accounts);setPending(data.pending);setAccess({ profileId: session.profileId, upgradeRequired: data.upgradeRequired === true });setConnectionsLoaded(true);}}).catch(error=>{if(!controller.signal.aborted)setConnectionsError(error.message);});
    return()=>controller.abort();
  },[session.demo,session.profileId,revision,mode]);
  const sync = useCallback(async (id?: string, accountIds?: string[], refresh = false) => {
    if (!allowed || action.current) return;
    setConnection(id);
    setPreview(null);
    action.current = true; setBusy(true); setProgressOpen(!refresh); setRetrySync(null); setReconnectRequired(false); setMessage(refresh ? "Syncing your bank transactions…" : accountIds?.length ? "Linking selected accounts and syncing transactions…" : "Bank authorized. Retrieving your accounts…");
    const syncRunId=Crypto.randomUUID();
    const requestedAt=performance.now();const visibleKey=selection?.attemptId?`${session.profileId}:${selection.connectionId}:${selection.syncAttemptId??selection.attemptId}`:undefined;
    const clientSelectionDurationMs=accountIds?.length&&selectionVisible.current?.key===visibleKey?bankElapsed(selectionVisible.current?.at,requestedAt):undefined;
    const controller = new AbortController(); abortRef.current = controller;
    try {
      for (let attempt = 0; attempt < 30; attempt++) {
        const data = await requestRef.current<SyncResult>("finverse/sync", { method: "POST", signal: controller.signal, body: JSON.stringify({ workspaceId: session.profileId, connectionId: id, selectedAccountIds: accountIds, accountMappings:Object.fromEntries(Object.entries(mappings).filter(([id,target])=>accountIds?.includes(id)&&target)), refresh: refresh && attempt === 0,syncRunId,syncRequestKind:attempt===0?'start':'poll',attemptId:selection?.attemptId,clientSelectionDurationMs }) });
        const receivedAt=performance.now();
        if (!active.current || controller.signal.aborted) return;
        if (data.status === "authorize" && data.linkUrl) {
          const result = await runBankHostedSession(()=>WebBrowser.openAuthSessionAsync(data.linkUrl!, "clover://accounts"),signal=>{
            if(!data.attemptId&&signal.stage!=='finverse_open')return Promise.resolve();
            return requestRef.current('finverse/journey',{method:'POST',body:JSON.stringify({workspaceId:session.profileId,connectionId:data.connectionId??id,...(data.attemptId?{attemptId:data.attemptId,...signal}:{outcome:'started'})})});
          });
          if (!active.current || controller.signal.aborted) return;
          if (result.type !== "success") { setMessage("Bank sync cancelled."); return; }
          const url = new URL(result.url);
          if (url.protocol !== "clover:" || url.hostname !== "accounts" || url.searchParams.get("finverse") !== "connected" || url.searchParams.get("finverseConnection") !== id) { setMessage("Bank sync could not be completed. Please try again."); return; }
          continue;
        }
        if (data.status === "select_accounts" && data.accounts && data.connectionId) {
          setConnection(data.connectionId); setSelection({ accounts: data.accounts, remaining: data.remaining ?? 0, connectionId: data.connectionId,syncAttemptId:data.syncAttemptId,attemptId:data.attemptId,receivedAt,requestedAt }); setSelected([]); setMessage(""); setRevision(v=>v+1); return;
        }
        if (data.status === "retrieving") {
          await new Promise<void>(resolve => { const done = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", done); resolve(); }; const timer = setTimeout(done, 3000); controller.signal.addEventListener("abort", done, { once: true }); });
          if (controller.signal.aborted) return;
          continue;
        }
        if (data.status !== "ready") throw new Error("Bank sync has not completed. Please retry from Finish linking.");
        if (data.preview && data.connectionId) setPreview({ profileId: session.profileId, connectionId: data.connectionId, row: data.preview,syncAttemptId:data.syncAttemptId,attemptId:data.attemptId,receivedAt,requestedAt });
        setSelection(null); setPending(p=>p.filter(c=>c.id!==id)); setMessage(data.message || `${accountIds?.length ? `${accountIds.length} account${accountIds.length===1?"":"s"} linked. ` : ""}${data.transactions?.imported ? `${data.transactions.imported} new transactions added.` : "Already up to date."}`); setRevision(v=>v+1); refreshRef.current(); syncedRef.current(); return;
      }
      setMessage("Finverse is still retrieving your accounts. Return through Finish linking or Notifications to check progress.");
    } catch (error) { if (active.current && !controller.signal.aborted) { setMessage(bankErrorMessage(error, "Unable to sync your bank.")); setSelection(null); setRevision(v => v + 1); syncedRef.current(); setRetrySync({ id, accountIds, refresh }); setReconnectRequired(error instanceof ApiError && error.data?.reconnectRequired === true); } }
    finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        action.current = false;
        if (active.current) setBusy(false);
      }
    }
  }, [selection, mappings, allowed, session.profileId]);
  const callbackHandled = useRef("");
  useEffect(() => { if (allowed && session.offlineStatus.online && callbackConnection && callbackHandled.current !== callbackConnection) { callbackHandled.current = callbackConnection; router.setParams({ finverse: undefined, finverseConnection: undefined, finverseWorkspace: undefined }); setConnection(callbackConnection); void sync(callbackConnection); } }, [allowed, session.offlineStatus.online, callbackConnection, sync]);
  function backToBanks() {
    abortRef.current?.abort();
    router.setParams({ finverse: undefined, finverseConnection: undefined, finverseWorkspace: undefined });
    setProgressOpen(false); setSelection(null); setRetrySync(null); setReconnectRequired(false); setMessage(""); setRevision(v => v + 1);
  }
  async function cancelSetup(id: string) {
    if (action.current && !abortRef.current) return;
    abortRef.current?.abort();
    abortRef.current = null;
    action.current = true; setBusy(true); setCancelling(true);
    try {
      const result = await requestRef.current<{message:string}>("finverse/unlink", { method: "POST", body: JSON.stringify({ workspaceId: session.profileId, connectionId: id }) });
      setPending(current => current.filter(bank => bank.id !== id));
      backToBanks(); setMessage(result.message); syncedRef.current();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Unable to cancel setup."); }
    finally { action.current = false; if (active.current) { setBusy(false); setCancelling(false); } }
  }
  async function confirmUnlink(account: {id:string;name:string;connectionId:string}) {
    if (action.current) return;
    if (unlinkId !== account.id) { setUnlinkId(account.id); return; }
    action.current = true;
    setBusy(true);
    try {
      const result = await requestRef.current<{ message: string }>("finverse/unlink", {
        method: "POST",
        body: JSON.stringify({ workspaceId: session.profileId, accountId: account.id }),
      });
      setLinked(current => current.filter(row => row.connectionId !== account.connectionId));
      setUnlinkId(null);
      setMessage(result.message);
      setRevision(value => value + 1);
      syncedRef.current();
    } catch (error) {
      setMessage(bankErrorMessage(error, "Unable to unlink."));
    } finally {
      action.current = false;
      if (active.current) setBusy(false);
    }
  }
  async function connect(bank: Bank) {
    if (action.current || session.demo) return;
    if (Platform.OS === "web") { setMessage("Use Clover’s mobile website or the iOS or Android app to connect a bank."); return; }
    telemetry("bank_link_stage", { stage: "picker_selection", surface: "bank_picker" });
    action.current = true; setBusy(true); setMessage(`Opening ${bank.name} with Finverse…`);
    let linkCreated = false;
    try {
      const data = await requestRef.current<{ connectionId: string; linkUrl: string;attemptId?:string }>("finverse/link", { method: "POST", body: JSON.stringify({ workspaceId: session.profileId, institutionId: bank.id }) });
      if (!active.current) return;
      setConnection(data.connectionId);
      linkCreated = true;
      const result = await runBankHostedSession(()=>WebBrowser.openAuthSessionAsync(data.linkUrl,"clover://accounts"),signal=>{
        if(!data.attemptId&&signal.stage!=='finverse_open')return Promise.resolve();
        return requestRef.current('finverse/journey',{method:'POST',body:JSON.stringify({workspaceId:session.profileId,connectionId:data.connectionId,...(data.attemptId?{attemptId:data.attemptId,...signal}:{outcome:'started'})})});
      });
      if (!active.current) return;
      if (result.type === "success") {
        const url = new URL(result.url);
        if (url.protocol === "clover:" && url.hostname === "accounts" && url.searchParams.get("finverse") === "connected" && url.searchParams.get("finverseConnection") === data.connectionId) {
          action.current = false; await sync(data.connectionId); return;
        }
        setMessage("The bank connection was not completed. Please try again.");
      } else setMessage("Bank connection cancelled. You can try again when you’re ready.");
    } catch (error) {
      if (!linkCreated) telemetry("bank_link_stage", { stage: "link_request_failed", status: error instanceof ApiError ? error.status : 0, surface: "bank_picker" });
      if (error instanceof ApiError && (error.data?.code === "CLOVER_PLAN_REQUIRED" || error.data?.upgradeRequired === true)) {
        router.push("/settings?section=plan");
      } else if (active.current) setMessage(bankErrorMessage(error, "Unable to connect your bank."));
    }
    finally { action.current = false; if (active.current) setBusy(false); }
  }
  const progressId = connection ?? callbackConnection;
  const progressBank = pending.find(bank => bank.id === progressId);
  const cancelId = progressId && progressBank && !linked.some(account => account.connectionId === progressId) ? progressId : undefined;
  const setupActions = (id?: string) => <View style={{ flexDirection: "row", gap: 8 }}>
    <Button secondary title="Back to Banks" disabled={cancelling} onPress={backToBanks} />
    {id ? <Button secondary title="Cancel" danger disabled={cancelling} onPress={() => void cancelSetup(id)} /> : null}
  </View>;
  const visiblePreview = preview?.profileId === session.profileId ? preview : null;
  const previewKey=visiblePreview?`${visiblePreview.profileId}:${visiblePreview.connectionId}:${visiblePreview.syncAttemptId??visiblePreview.attemptId??'legacy'}`:null;
  const reportPreview=useBankVisibleStage(previewNode,previewKey,isFocused&&session.offlineStatus.online&&Boolean(visiblePreview),async at=>{
    if(!visiblePreview)return true;const {profileId,connectionId,row,attemptId,syncAttemptId,receivedAt,requestedAt}=visiblePreview;
    try{await requestRef.current('finverse/displayed',{method:'POST',body:JSON.stringify({workspaceId:profileId,connectionId,kind:row.kind,...(syncAttemptId?{syncAttemptId}:{}),...(attemptId?{attemptId,durationMs:bankElapsed(receivedAt,at),requestToVisibleMs:bankElapsed(requestedAt,at)}:{})})});return true;}
    catch(error){return error instanceof ApiError&&error.status<500;}
  });
  const selectionKey=selection?.attemptId?`${session.profileId}:${selection.connectionId}:${selection.syncAttemptId??selection.attemptId}`:null;
  const reportSelection=useBankVisibleStage(selectionNode,selectionKey,isFocused&&session.offlineStatus.online&&!busy&&Boolean(selection),async at=>{
    if(!selection||!selectionKey)return true;selectionVisible.current={key:selectionKey,at};
    try{await requestRef.current('finverse/journey',{method:'POST',body:JSON.stringify({workspaceId:session.profileId,connectionId:selection.connectionId,attemptId:selection.attemptId,...(selection.syncAttemptId?{syncAttemptId:selection.syncAttemptId}:{}),stage:'account_list_displayed',outcome:'succeeded',durationMs:bankElapsed(selection.receivedAt,at),requestToVisibleMs:bankElapsed(selection.requestedAt,at)})});return true;}
    catch(error){return error instanceof ApiError&&error.status<500;}
  });
  const selectionPanel = selection ? <View style={{ gap: 12 }}><Heading>{progressBank ? `Select ${progressBank.name} accounts` : "Select bank accounts"}</Heading><Body>{selection.remaining} new account slots available. Previously used accounts can be reconnected.</Body>{selection.accounts.map((account,index) => {
      const checked = selected.includes(account.id), disabled = busy || (!checked && !account.reserved && selection.accounts.filter(a => selected.includes(a.id) && !a.reserved).length >= selection.remaining);
      return <View key={account.id} style={{gap:6}}><Pressable ref={index===0?selectionNode:undefined} onLayout={index===0?reportSelection:undefined} accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} disabled={disabled} onPress={() => setSelected(current => checked ? current.filter(id => id !== account.id) : [...current, account.id])} style={{ padding: 14, borderWidth: 1, borderColor: checked ? colors.teal : colors.line, borderRadius: 12 }}><Text style={{ color: colors.ink }}>{checked ? "✓ " : "○ "}{account.name}{account.existingAccountName ? ` · Reuse ${account.existingAccountName}; keep all history` : ""}{account.reserved ? " · Already included this period" : ""}</Text></Pressable>{checked?<View style={{gap:6}}><Body>Link to an existing account:</Body><Button secondary title={account.suggestedAccountId?'Use matching account':'Create a new account card'} onPress={()=>setMappings(m=>({...m,[account.id]:''}))}/>{account.candidates?.map(c=><Button key={c.id} secondary title={`${mappings[account.id]===c.id?'✓ ':''}${c.name}${c.last4?` •••• ${c.last4}`:''}`} onPress={()=>setMappings(m=>({...m,[account.id]:c.id}))}/>)}</View>:null}</View>;
    })}<Button title="Link selected accounts" disabled={busy || !selected.length} onPress={() => void sync(selection.connectionId, selected)} />{setupActions(selection.connectionId)}{message?<Notice>{message}</Notice>:null}</View> : null;
  if (progressOpen || (callbackConnection && callbackHandled.current !== callbackConnection && !access && !connectionsError)) return <View style={{gap:16,padding:20}} accessibilityLabel="Bank connection progress">
    {(!busy && !retrySync && selectionPanel) || <>
      <Heading>{progressBank?.name ?? "Bank connection"} {busy ? "linking in progress" : retrySync ? "needs attention" : "update"}</Heading>
      {busy || !access ? <ActivityIndicator color={colors.teal}/> : null}
      <Notice>{message || "Retrieving your accounts…"}</Notice>
      {visiblePreview ? <View ref={previewNode} collapsable={false} onLayout={reportPreview}>
        <Body>{visiblePreview.row.label}</Body>
        <Body>{visiblePreview.row.kind === "balance" ? "Bank balance" : "Booked transaction"} · {money(visiblePreview.row.amount, visiblePreview.row.currency)}</Body>
        <Button title={visiblePreview.row.kind === "balance" ? "View accounts" : "View transaction"} onPress={() => {
          if (visiblePreview.row.kind === "balance") router.navigate("/accounts");
          else router.push({ pathname: "/transaction/[id]", params: { id: visiblePreview.row.id } });
        }} />
      </View> : null}
      {reconnectRequired ? <Body>Choose your bank again to start a fresh connection.</Body> : null}
      {setupActions(cancelId)}
    </>}
  </View>;
  if (mode === "sync" && accountId && connectionsError) return <View style={{ gap: 12 }}><Body>{connectionsError}</Body><Button title="Retry bank connection status" secondary onPress={() => setRevision(v => v + 1)} /></View>;
  if (mode === "sync" && accountId && !connectionsLoaded) return <Body>Checking bank connection…</Body>;
  if (mode === "sync" && accountId && !linked.some(a => a.id === accountId)) return null;
  if (mode === "sync" && !connectionsLoaded && !session.demo) return <View style={{ gap: 12 }}><Notice>{connectionsError || "Loading linked accounts…"}</Notice>{connectionsError ? <Button secondary title="Try again" onPress={() => setRevision(v => v + 1)} /> : null}</View>;
  const syncAccounts=linked.filter(a=>!accountId||a.id===accountId);
  return <View style={{gap:16}}>
    <SignupTrialSummary trial={session.data?.entitlement.trial?.status === "active" ? session.data.entitlement.trial : null} />
    {mode === "connect" ? <ResourceUpgradeNotice resource="linkedBanks" /> : null}

    {pending.map(c=><FinversePendingChip key={c.id} connection={c} busy={busy} resumeDisabled={!allowed} onResume={()=>void sync(c.id)} onCancel={()=>void cancelSetup(c.id)}/>)}
    {mode === "connect" ? <>{banksLoaded ? <FinverseBankPicker banks={banks} busy={busy} onConnect={bank=>void connect(bank)}/> : <Notice>{bankMessage}</Notice>}</> : null}
    {syncAccounts.length ? <Heading>Connected accounts</Heading> : null}
    {syncAccounts.length ? syncAccounts.map(account => {
      const palette = accountCardPalette({ ...account, type: account.type ?? "bank" });
      const presentation = bankLinkPresentation(account);
      const textStyle = { color: palette.foreground };
      return (
        <LinearGradient
          key={account.id}
          colors={palette.colors}
          locations={palette.locations}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={{ gap: 8, padding: 16, borderRadius: 22 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <BankLogo path={account.logoUrl} size={38} />
            <Text style={{ ...textStyle, fontWeight: "700", flex: 1 }}>{account.name}</Text>
          </View>
          {account.last4 ? <Text style={textStyle}>•••• {account.last4}</Text> : null}
          <Text style={textStyle}>Last synced · {bankSyncDate(account.lastSyncedAt) ?? "Not yet synced"}</Text>
          {presentation.label !== "Connected" ? <Text accessibilityLiveRegion="polite" style={textStyle}>{presentation.label}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginTop: 4 }}>
            <Button secondary title={busy && connection === account.connectionId ? "Syncing…" : "Sync"} icon={busy && connection === account.connectionId ? undefined : "sync"} leading={busy && connection === account.connectionId ? <ActivityIndicator color={colors.teal} size="small" /> : undefined} disabled={busy || !allowed || presentation.pending} onPress={() => void sync(account.connectionId, [], true)} />
            <Pressable accessibilityRole="button" accessibilityLabel={unlinkId === account.id ? "Confirm unlinking" : `Unlink ${account.name}`} disabled={busy || presentation.pending} onPress={() => confirmUnlink(account)} style={{ minHeight: 44, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", opacity: busy || presentation.pending ? 0.5 : 1 }}>
              <Text style={textStyle}>{unlinkId === account.id ? "Confirm unlinking" : "Unlink"}</Text>
            </Pressable>
          </View>
        </LinearGradient>
      );
    }) : mode === "sync" ? <>

      {banksLoaded ? <FinverseBankPicker key={`${session.profileId}:${revision}`} banks={banks} busy={busy} onConnect={bank => void connect(bank)} /> : <Notice>{bankMessage}</Notice>}
    </> : null}
    {!banksLoaded && bankMessage !== "Loading banks…" && !session.demo ? <Button secondary title="Retry bank list" onPress={()=>setRevision(v=>v+1)}/> : null}
    {message?<Notice>{message}</Notice>:null}
    {retrySync ? <Button secondary title="Retry" disabled={busy || !session.offlineStatus.online} onPress={() => void sync(retrySync.id, retrySync.accountIds, retrySync.refresh)} /> : null}
  </View>;
}
