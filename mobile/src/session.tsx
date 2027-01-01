import { SplitReceiptQueue, type PendingBill } from "./offline/split-receipts";
import { receiptTransport } from "./offline/split-receipt-transport";
import { publishSavedBill } from "./bill-entry-events";
import { importPollTimings } from "../../shared/import-commit-timing";
import { clearWidgetSnapshot } from "./widget-snapshot";
import { BootstrapRequests, RequestCancelledError, RequestTimeoutError, boundedRequest } from "./request-lifecycle";
import type { ReceiptCaptureLocation } from "../../shared/receipt-capture-location";
import { OnboardingPersistence } from "./onboarding-persistence";
import { nativeImportIsComplete, needsNativeImportResume } from "../../shared/native-import-status";
import { notifyImportQueued } from "./import-handoff";
import { PageCache, isPageRead, isReceiptPreview } from "./page-cache";
import { selectRecentProfile } from "./profile-selection";

import { updateNativePlanAnalytics } from "./analytics";
import { uploadInParts } from "./offline/resumable-upload";
import { isUploadPhoto } from "../../shared/native-upload";
import { prepareSelectedPhoto, readDeviceText } from "./offline/device-text";
import { FileQueue, type QueuedFile } from "./offline/file-queue";
import {
  selectedUploadPartReader,
  clearTemporaryOfflineCopies,
} from "./offline/file-storage";
import NetInfo from "@react-native-community/netinfo";
import * as Crypto from "expo-crypto";
import { Alert, Platform } from "react-native";
import { apiBase, ApiError, NetworkError } from "./api";
import { OfflineEngine } from "./offline/engine";
import { openOfflineStore } from "./offline/store";
import type { CacheEntry } from "./offline/types";
import type { OfflineStatus } from "./offline/types";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import { apiRequest } from "./api";
import { sampleBootstrap, sampleTransactions } from "./sample-data";
import type { Bootstrap, Profile, Transaction } from "./types";
import { removeUploadCopy, type SelectedFile } from "./upload";

type Session = {
  completeOnboarding: (choices: { experience?: string; currency: string; locale: string; timeZone: string }) => Promise<void>;
  presentedHome: string | null;
  setPresentedHome: (path: string | null) => void;
  cached: <T>(path: string) => T | null;
  receipts: SplitReceiptQueue | null;
  pendingBills: PendingBill[];
  fileQueue: FileQueue | null;
  queuedFiles: QueuedFile[];
  offline: OfflineEngine | null;
  offlineStatus: OfflineStatus;
  demo: boolean;
  ready: boolean;
  setupPending: boolean;
  data: Bootstrap | null;
  error: string;
  profileId: string;
  setProfileId: (id: string) => void;
  refresh: () => void;
  refreshImportProfile: (workspaceId: string) => void;
  download: (path: string) => Promise<string>;
  request: <T>(path: string, options?: RequestInit, requireNetwork?: boolean) => Promise<T>;
  rows: Transaction[];
  updateSample: (row: Transaction) => void;
  signOut: (options?: { accountDeleted?: boolean }) => Promise<void>;
  uploads: Record<
    string,
    { file: SelectedFile; profileId: string; started?: boolean }
  >;
  registerUpload: (
    id: string,
    file: SelectedFile,
    targetProfileId?: string,
    importMode?: QueuedFile["importMode"],
    receiptCaptureLocation?: ReceiptCaptureLocation,
    cameraPhoto?: boolean,
    firstReceiptScan?: QueuedFile["firstReceiptScan"],
    additional?: { id: string; file: SelectedFile }[],
  ) => Promise<void>;
  markUploadStarted: (id: string) => void;
};
const Context = createContext<Session | null>(null);
export function SessionProvider({
  children,
  userId,
  demo,
  getToken,
  signOut,
}: {
  children: ReactNode;
  userId?: string | null;
  demo: boolean;
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
  signOut: () => Promise<void>;
}) {
  const [data, setData] = useState<Bootstrap | null>(
    demo ? sampleBootstrap : null,
  );
  const [profileId, setProfile] = useState(
    demo ? sampleBootstrap.profiles[0].id : "",
  );
  const [presentedHome, setPresentedHome] = useState<string | null>(null);
  const pageCache = useRef(new PageCache());
  const refreshImportProfile = useCallback((workspaceId: string) => {
    pageCache.current.clearWorkspace(workspaceId);
  }, []);
  const cached = useCallback(<T,>(path: string) => /^home\?/.test(path) ? pageCache.current.home<T>(path) : pageCache.current.peek<T>(path), []);
  const preferredProfile = useRef("");
  const verifiedBootstrap = useRef<Bootstrap | null>(null);
  const bootstrapDenied = useRef(false);
  const manuallySelectedProfile = useRef(false);
  const [error, setError] = useState("");
  const [rows, setRows] = useState(sampleTransactions);
  const [revision, setRevision] = useState(0);
  const [uploads, setUploads] = useState<Session["uploads"]>({});
  const uploadCopies = useRef<string[]>([]);
  useEffect(
    () => () => {
      uploadCopies.current.forEach(removeUploadCopy);
    },
    [],
  );
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  const [receipts,setReceipts] = useState<SplitReceiptQueue|null>(null);
  const [pendingBills,setPendingBills] = useState<PendingBill[]>([]);
  const [fileQueue, setFileQueue] = useState<FileQueue | null>(null);
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>([]);
  const fileQueueRef = useRef<FileQueue | null>(null);
  const [offline, setOffline] = useState<OfflineEngine | null>(null);
  const [offlineStatus, setOfflineStatus] = useState<OfflineStatus>({
    online: true,
    syncing: false,
    pending: 0,
    conflicts: 0,
    lastSync: null,
    error: "",
  });
  const offlineReady = useRef<Promise<OfflineEngine | null>>(
    Promise.resolve(null),
  );
  const [, showRestoredBalance] = useState(0);
  const overviewEngine = useRef<Promise<OfflineEngine | null>>(Promise.resolve(null));
  const [bootstrapRequests] = useState(() => new BootstrapRequests());
  const setupQueue = useRef<OnboardingPersistence | null>(null);
  const setupProfileRevision = useRef(0);
  const setupProfileResolved = useRef(false);
  const transport = useCallback(
    async <T,>(path: string, options?: RequestInit) => {
      if (demo) throw new Error("Sample mode never connects to your account.");
      const homeSection = path.startsWith("home?") && ["overview","details"].includes(new URLSearchParams(path.split("?")[1]).get("section") ?? "");
      const networkPath = homeSection ? path + "&deferReviews=1" : path;
      const load = async (signal?: AbortSignal) => {
        const token = async (fresh = false) => {
          try { return await boundedRequest(() => tokenRef.current(fresh ? { skipCache: true } : undefined), { signal, timeoutMs: 8000 }); }
          catch (error) { if (error instanceof RequestTimeoutError) throw new NetworkError("Clover could not verify your session yet. Check your connection and try again."); throw error; }
        };
        let value = await token();
        if (!value) throw new ApiError("Your session expired. Please sign in again.", 401);
        try { return await apiRequest<T>(value, networkPath, { ...options, ...(signal ? { signal } : {}) }); }
        catch (error) {
          // Refresh only a rejected read, once. Never replay a financial mutation.
          if (!(error instanceof ApiError) || error.status !== 401 || (options?.method ?? "GET").toUpperCase() !== "GET") throw error;
          value = await token(true);
          if (!value) throw error;
          return apiRequest<T>(value, networkPath, { ...options, ...(signal ? { signal } : {}) });
        }
      };
      return path === "bootstrap" && !options?.signal ? bootstrapRequests.read(load) : load(options?.signal ?? undefined);
    },
    [demo, bootstrapRequests],
  );
  useEffect(() => {
    if (demo || !userId || Platform.OS === "web") return;
    NetInfo.configure({ reachabilityUrl: `${apiBase()}/api/health`, reachabilityMethod: "HEAD", useNativeReachability: false });
    let receiptQueue: SplitReceiptQueue | undefined;
    let active = true,
      engine: OfflineEngine | null = null,
      unsubscribe: undefined | (() => void),
      network: undefined | (() => void);
    let resolveOverview!: (engine: OfflineEngine | null) => void;
    overviewEngine.current = new Promise(resolve => { resolveOverview = resolve; });
    offlineReady.current = (async () => {
      try {
        const store = await openOfflineStore(`${apiBase()}:${userId}`);
        engine = new OfflineEngine(store, transport, () => Crypto.randomUUID());
        setupQueue.current = new OnboardingPersistence(store, async choices => {
          const result = await transport<{ completed: boolean; profiles?: Profile[] }>("onboarding", { method: "POST", body: JSON.stringify(choices) });
          if (active && result.completed && result.profiles?.length) {
            const profiles = result.profiles;
            setupProfileRevision.current += 1;
            setupProfileResolved.current = true;
            // These IDs come from the authenticated setup response. Never
            // manufacture a local Profile or send page requests without one.
            setData(previous => previous ? { ...previous, profiles, needsOnboarding: false } : previous);
            setProfile(previous => selectRecentProfile(profiles, previous, preferredProfile.current));
          }
          return result;
        });
        const offlineStateReady = engine.init().then(() => ({ok: true as const}), error => ({ok: false as const, error}));
        const [savedProfile, cached] = await Promise.all([
          store.get<string>("selected-profile"),
          store.get<CacheEntry<Bootstrap>>("cache:bootstrap"),
          setupQueue.current.init(),
        ]);
        resolveOverview(active ? engine : null);
        preferredProfile.current = savedProfile ?? "";
        if (active && verifiedBootstrap.current && !manuallySelectedProfile.current) {
          setProfile(selectRecentProfile(verifiedBootstrap.current.profiles, preferredProfile.current, ""));
        }
        if (active && cached && !bootstrapDenied.current) {
          try {
            if (active) {
              const selected = selectRecentProfile(cached.value.profiles, "", preferredProfile.current);
              if (!selected) throw Error("No cached Profile.");
              const generation = pageCache.current.version;
              const home = await engine.homeOverviewSnapshot(selected, cached.value.defaultCurrency ?? "PHP");
              const verified = verifiedBootstrap.current;
              const accessMatches = !verified || (verified.offlineEpoch === cached.value.offlineEpoch &&
                verified.profiles.some(profile => profile.id === selected));
              if (home && active && !bootstrapDenied.current && accessMatches && pageCache.current.version === generation &&
                  !pageCache.current.home(home.path)) {
                pageCache.current.seed(home.path, home.value, home.savedAt);
                if (verified) showRestoredBalance(n=>n+1);
              }
              if (!active) { await engine.dispose(); return null; }
              if (!bootstrapDenied.current && !verifiedBootstrap.current) {
                setProfile(previous => previous || selected);
                setData(previous => previous ?? (setupQueue.current?.pending ? { ...cached.value, needsOnboarding: false, defaultCurrency: setupQueue.current?.pending.currency } : cached.value));
              }
              const entries = verifiedBootstrap.current ? [] : await engine.presentationCache(selected);
              if (active && !bootstrapDenied.current && !verifiedBootstrap.current) for (const entry of entries) {
                if (isPageRead(entry.path)) pageCache.current.seed(entry.path, entry.value, entry.savedAt);
              }
            }
          } catch { /* Expired access waits for fresh authenticated bootstrap. */ }
        }
        if (!active) {
          await engine.dispose();
          return null;
        }
        // Restore the balance before enumerating queued offline mutations.
        const offlineState = await offlineStateReady;
        if (!offlineState.ok) throw offlineState.error;
        if (!active) { await engine.dispose(); return null; }
        const copiesCleared = clearTemporaryOfflineCopies().catch(() => {});
        const owner = engine;
        const resumedImports = new Map<string, number>();
        const queue = new FileQueue(
          store,
          {
            status: async (file) => {
              const pollStartedAt = performance.now();
              const status = await transport<import("./types").ImportStatus>(
                `imports/${file.canonicalId ?? file.id}/status?workspaceId=${encodeURIComponent(file.workspaceId)}${file.pdfTiming && (!file.canonicalId || file.canonicalId === file.id) ? "&pdfTiming=1" : ""}`,
              );
              const commitNotice = !file.commitNotice && (!file.canonicalId || file.canonicalId === file.id) && typeof status.commitAgeMs === "number" ? {
                noticedAt: Date.now(),
                polling: importPollTimings(status.commitAgeMs, performance.now() - pollStartedAt),
              } : undefined;
              if (commitNotice || status.receiptTransaction?.workspaceId === file.workspaceId) pageCache.current.clearWorkspace(file.workspaceId);
              const needsPassword = status.importFile.processingPhase === "password_required" &&
                !status.visibleImportComplete && status.importFile.status !== "done";
              if(status.nativeUploadReceived === false && file.originalRetained !== false && !needsPassword) {
                throw Object.assign(new Error(status.nativeUploadFinalizing ? "Clover is still receiving this file. Check again shortly." : "Resume this upload."),{status:status.nativeUploadFinalizing ? 503 : 404});
              }
              const paused = /^(pause_requested|paused)$/.test(status.importFile.processingPhase ?? "");
              const cancelled = /^(cancel_requested|cancelled)$/.test(status.importFile.processingPhase ?? "");
              const recoverable = !paused && !cancelled && needsNativeImportResume(status);
              if (recoverable && !resumedImports.has(file.id)) {
                // Continue only the server-approved durable checkpoint, never resend the source.
                await transport(`imports/${file.canonicalId ?? file.id}/resume?workspaceId=${encodeURIComponent(file.workspaceId)}`,
                  { method: "POST" });
                resumedImports.set(file.id, Date.now());
              }
              return {
                needsPassword, paused, cancelled, commitNotice,
                pdfVisibilityTarget: status.pdfVisibilityTarget ?? undefined,
                receiptTransactionId: status.receiptTransactionId ?? undefined,
                receiptTransaction: status.receiptTransaction,
                processingPhase: status.importFile.processingPhase ?? undefined,
                progress: status.progress,
                message: status.importFile.processingMessage,
                canResume: status.canResume,
                done: nativeImportIsComplete(status),
                failed: (status.importFile.status === "failed" && !recoverable) ||
                  (recoverable && Date.now() - (resumedImports.get(file.id) ?? 0) > 60_000),
              };
            },
            unlock: async (file, password) => {
              const result = await transport<{canonicalImportFileId?: string; status?: string}>(`uploads/${file.id}/complete?workspaceId=${encodeURIComponent(file.workspaceId)}`,
                { method: "POST", body: JSON.stringify({password, ...(file.importMode ? {importMode:file.importMode} : {})}) });
              if (result.status === "password_required") {
                throw Object.assign(new Error("Enter the statement password to continue."), {status:422, data:{code:"IMPORT_PASSWORD_REQUIRED"}});
              }
              return {canonicalId: result.canonicalImportFileId};
            },
            upload: (file, bytes, control) => uploadInParts(transport,file,bytes,control,readDeviceText),
            control: async (file, action) => { await transport(`imports/${file.canonicalId ?? file.id}/control?workspaceId=${encodeURIComponent(file.workspaceId)}`, { method: "POST", body: JSON.stringify({ action }) }); },
            cancel: async file => { await transport(`uploads/${file.id}/cancel?workspaceId=${encodeURIComponent(file.workspaceId)}`,{method:"POST",body:"{}"}); },
          },
          (id) => owner.assertLocalAccess(id),
        );
        fileQueueRef.current = queue;
        let queueRevision = 0;
        const refreshQueuedFiles = () => {
          const revision = ++queueRevision;
          void queue.list().then(files => {
            if (active && revision === queueRevision) setQueuedFiles(files);
          }).catch(error => {
            if (active && revision === queueRevision) setOfflineStatus(s => ({ ...s, error: (error as Error).message }));
          });
        };
        queue.subscribe(refreshQueuedFiles);
        // NetInfo's initial subscription event updates reachability without
        // delaying authenticated bootstrap on its separate network probe.
        if (!active) {
          await queue.close();
          await engine.dispose();
          return null;
        }
        void queue.pruneUnreferencedSources().catch(() => {});
        receiptQueue = new SplitReceiptQueue(store,{
          ...receiptTransport(transport),
          access:id=>owner.assertLocalAccess(id),
          changed:rows=>{if(active) setPendingBills(rows);},
          saved:(id,bill,localId)=>{
            if(!active) return;
            pageCache.current.clearWorkspace(id);
            publishSavedBill(id,bill,localId);
          },
        });
        await copiesCleared;
        if (!active) return null;
        await receiptQueue.restore();
        if(!active) return null;
        setReceipts(receiptQueue);
        setFileQueue(queue);
        refreshQueuedFiles();
        void queue.reportUnseenReceipts().catch(() => {});
        setOffline(engine);
        setOfflineStatus({ ...engine.status });
        unsubscribe = engine.subscribe((event, workspaceId) => {
          if (active) {
            setOfflineStatus({ ...engine!.status });
            if (event === "files-cleared") { receiptQueue?.reset(); pageCache.current.clear(); refreshQueuedFiles(); }
            if (event === "mutation-synced" && workspaceId) pageCache.current.clearWorkspace(workspaceId);
          }
        });
        network = NetInfo.addEventListener((state) => {
          if (active) {
            const online =
              state.isConnected !== false &&
              state.isInternetReachable !== false;
            receiptQueue?.connect(online);
            const changed = engine!.status.online !== online;
            void engine!
              .setOnline(online)
              .then(() => {
                if (changed) setRevision((n) => n + 1);
                if (engine!.status.online) return queue.flush();
              })
              .catch(() => {});
          }
        });
        return engine;
      } catch (e) {
        resolveOverview(null);
        if (active)
          setOfflineStatus((s) => ({ ...s, error: (e as Error).message }));
        return null;
      }
    })();
    return () => {
      active = false;
      resolveOverview(null);
      overviewEngine.current = Promise.resolve(null);
      unsubscribe?.();
      network?.();
      setReceipts(null);
      setPendingBills([]);
      void (async () => {
        await receiptQueue?.close();
        await fileQueueRef.current?.close();
        await engine?.dispose();
      })().catch(() => {});
    };
  }, [demo, userId, transport]);
  const hasActiveUploads = queuedFiles.some(file => ["queued", "sending", "finalizing", "processing"].includes(file.state));
  useEffect(() => {
    if (!fileQueue || !offlineStatus.online || !hasActiveUploads) return;
    const tick = () => { if (AppState.currentState !== "background") void fileQueue.flush().catch(() => {}); };
    const timer = setInterval(tick, 4000);
    const listener = AppState.addEventListener("change", state => {
      if (state === "active") tick();
    });
    return () => { clearInterval(timer); listener.remove(); };
  }, [fileQueue, offlineStatus.online, hasActiveUploads]);

  const request = useCallback(
    async <T,>(path: string, options?: RequestInit, requireNetwork = false) => {
      if (path.startsWith("adviser/chat") && options?.method === "POST" && !demo && !(await transport<{allowed:boolean}>("settings/ai-consent")).allowed) throw new Error("AI permission was not granted. You can enable it in Privacy and Data Use.");
      if (path.startsWith("settings/ai-consent")) return transport<T>(path, options);
      const overview = (!options?.method || options.method === "GET") && path.startsWith("home?") &&
        new URLSearchParams(path.split("?")[1]).get("section") === "overview";
      const engine = await (overview ? overviewEngine.current : offlineReady.current);
      const read = () => engine ? engine.request<T>(path, options, requireNetwork) : transport<T>(path, options);
      if ((options?.method ?? "GET").toUpperCase() !== "GET") {
        if (isReceiptPreview(path)) return read();
        pageCache.current.clear();
        try { return await read(); } finally { pageCache.current.clear(); }
      }
      try {
        return !requireNetwork && isPageRead(path) ? await pageCache.current.read(path, read, true) : await read();
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) pageCache.current.clear();
        throw error;
      }
    },
    [transport, demo],
  );
  const flushSetup = useCallback(async () => {
    const engine = await offlineReady.current;
    if (!setupQueue.current?.pending || (engine && !engine.status.online)) return;
    try { await setupQueue.current.flush(); }
    catch (error) {
      setError(error instanceof Error ? error.message : "Clover could not open Home. Please try again.");
      throw error;
    }
    setRevision(n => n + 1);
  }, []);
  useEffect(() => {
    if (demo) return;
    const tick = () => { if (AppState.currentState !== "background") void flushSetup().catch(() => {}); };
    tick(); const timer = setInterval(tick, 5000);
    return () => clearInterval(timer);
  }, [demo, flushSetup]);
  useEffect(() => {
    if (demo || !userId) return;
    let current = true;
    const setupRevision = setupProfileRevision.current;
    setError("");
    // Start network verification alongside secure storage, not after every cached page is read.
    let verified = false;
    transport<Bootstrap>("bootstrap").then(result => { verified = true; return result; })
      .catch(async error => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          bootstrapDenied.current = true;
          verifiedBootstrap.current = null;
          pageCache.current.clear();
          if (current) { setData(null); setProfile(""); }
          void offlineReady.current.then(engine => engine?.store.remove("cache:bootstrap")).catch(() => {});
        }
        if (!(error instanceof NetworkError) || bootstrapDenied.current) throw error;
        const engine = await offlineReady.current;
        if (!engine) throw error;
        await engine.assertLocalAccess();
        const cached = await engine.store.get<CacheEntry<Bootstrap>>("cache:bootstrap");
        if (!cached) throw error;
        return cached.value;
      })
      .then((result) => {
        // A bootstrap requested before setup completed must not replace the
        // newly authorized starter Profile with its older empty list.
        if (!current || setupRevision !== setupProfileRevision.current) return;
        if (verified) {
          bootstrapDenied.current = false;
          verifiedBootstrap.current = result;
          void offlineReady.current.then(engine => engine?.acceptBootstrap(result)).catch(() => {});
        }
        if (result.profiles.length) setupProfileResolved.current = true;
        setData(previous => {
          if (previous && (previous.offlineEpoch !== result.offlineEpoch ||
            previous.profiles.map(p => p.id).join() !== result.profiles.map(p => p.id).join())) pageCache.current.clear();
          return setupQueue.current?.pending || setupQueue.current?.completed ? { ...result, needsOnboarding: false, ...(setupQueue.current?.pending ? { defaultCurrency: setupQueue.current?.pending.currency } : {}) } : result;
        });
        const selected = selectRecentProfile(result.profiles, preferredProfile.current, preferredProfile.current);
        if (selected && !result.needsOnboarding && (result.preferences?.defaults.defaultLandingPage ?? "dashboard") === "dashboard") void request(`home?workspaceId=${encodeURIComponent(selected)}&currency=${result.defaultCurrency}&section=overview`).catch(() => {});
        if (result.entitlement.analytics) updateNativePlanAnalytics(result.entitlement.analytics);
        setProfile((previous) =>
          selectRecentProfile(result.profiles, previous, preferredProfile.current),
        );
      })
      .catch((e: Error) => {
        if (current && !(e instanceof RequestCancelledError) && setupRevision === setupProfileRevision.current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [demo, userId, transport, request, revision]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") bootstrapRequests.cancel("app_background");
      if (state === "active") {
        // Start current-session revalidation immediately, independent of reachability probes.
        setRevision((n) => n + 1);
        void offlineReady.current.then(async (engine) => {
          // Recheck Clover reachability when returning from background.
          const connection = await NetInfo.fetch();
          await engine?.setOnline(
            connection.isConnected !== false &&
              connection.isInternetReachable !== false,
          );
          if (engine?.status.online) await fileQueueRef.current?.flush();
        }).catch(() => {});
      }
    });
    return () => { subscription.remove(); bootstrapRequests.cancel("session_closed"); };
  }, [bootstrapRequests]);
  useEffect(()=>{
    if(!receipts) return;
    const subscription=AppState.addEventListener("change",state=>{
      if(state==="active") receipts.flush(true);
    });
    return ()=>subscription.remove();
  },[receipts]);
  useEffect(()=>{if(data) receipts?.flush(true);},[receipts,data]);
  return (
    <Context.Provider
      value={{
        cached, presentedHome, setPresentedHome,
        receipts,pendingBills,fileQueue,
        queuedFiles,
        offline,
        offlineStatus,
        demo,
        data,
        error,
        profileId,
        ready: Boolean(data),
        setupPending: !profileId && Boolean(setupQueue.current?.pending || (setupQueue.current?.completed && !setupProfileResolved.current)),
        request,
        download: async (path) => {
          if (demo) throw new Error("Sign in to export your records.");
          const token = await tokenRef.current();
          if (!token)
            throw new Error("Your session expired. Please sign in again.");
          return apiRequest<string>(token, path, {}, "text");
        },
        completeOnboarding: async (choices) => {
          if (demo) { setData(previous => previous ? { ...previous, needsOnboarding: false } : previous); return; }
          const engine = await offlineReady.current;
          if (!engine) throw new Error("Secure storage is still opening. Please try again.");
          if (!setupQueue.current) throw new Error("Setup storage is not ready. Please retry.");
          await setupQueue.current.save(choices);
          setData(previous => previous ? { ...previous, needsOnboarding: false, defaultCurrency: choices.currency } : previous);
          void flushSetup().catch(() => {});
        },
        setProfileId: (id) => {
          if (data?.profiles.some((p) => p.id === id)) {
            manuallySelectedProfile.current = true;
            preferredProfile.current = id;
            setProfile(id);
            void offlineReady.current.then(engine => engine?.store.set("selected-profile", id)).catch(() => {});
          }
        },
        refreshImportProfile,
        refresh: () => { pageCache.current.clear(); void flushSetup().catch(() => {}); setRevision((n) => n + 1); },
        rows,
        uploads,
        registerUpload: async (id, file, targetProfileId = profileId, importMode, receiptCaptureLocation, cameraPhoto, firstReceiptScan, additional = []) => {
          if (!data?.profiles.some((p) => p.id === targetProfileId)) throw new Error("Choose a Profile before importing.");

          if (!demo && Platform.OS !== "web") {
            const picks = [{ id, file }, ...additional];
            const retained: string[] = [];
            let started = 0;
            let uploadQueue = fileQueueRef.current;
            try {
              if (!uploadQueue) {
                await offlineReady.current;
                uploadQueue = fileQueueRef.current;
              }
              if (!uploadQueue) throw new Error("Secure file storage could not open. Please try again.");
              if (picks.length > 1) {
                const pending = (await uploadQueue.list()).filter(item => item.state !== "done");
                if (pending.length + picks.length > 10 ||
                    pending.reduce((n, item) => n + (item.state === "processing" ? 0 : item.size), 0)
                      + picks.reduce((n, item) => n + (item.file.size ?? 0), 0) > 50 * 1024 * 1024)
                  throw new Error("Choose fewer photos. Clover can hold up to 10 files and 50 MB offline.");
              }
              for (const { id, file } of picks) {
                const queued: QueuedFile = {
                  id,
                  workspaceId: targetProfileId,
                  name: file.name,
                  mimeType: file.mimeType ?? "application/octet-stream",
                  size: file.size ?? 0,
                  createdAt: new Date().toISOString(),
                  state: "draft",
                  importMode,
                  libraryBatch: picks.length > 1,
                  receiptCaptureLocation,
                  cameraPhoto,
                  firstReceiptScan,
                };
                // Batch OCR runs from retained bytes during transfer. Starting
                // ten recognizers here would contend for the same device slot.
                const preparation = picks.length === 1 && isUploadPhoto(queued.name, queued.mimeType)
                  ? prepareSelectedPhoto(queued, file.uri, Boolean(cameraPhoto || importMode === "receipt"))
                  : undefined;
                try {
                  started++;
                  await uploadQueue.add(queued, selectedUploadPartReader(file), preparation);
                  retained.push(id);
                } finally {
                  if (preparation) void preparation.full.then(() => removeUploadCopy(file.uri), () => removeUploadCopy(file.uri));
                  else removeUploadCopy(file.uri);
                }
              }
            } catch (error) {
              for (const id of retained) await uploadQueue?.remove(id);
              for (const pick of picks.slice(started)) removeUploadCopy(pick.file.uri);
              throw error;
            }
            const retainedQueue = uploadQueue;
            notifyImportQueued();
            // Retain the source before dismissing. The session owns this task,
            // so navigating away cannot discard the file or the consent step.
            void (async () => {
              // Let the native sheet finish dismissing before presenting consent.
              await new Promise(resolve => setTimeout(resolve, 400));
              for (const key of retained) await retainedQueue.enqueue(key);
              if (offlineStatus.online) await retainedQueue.flush();
            })().catch(() => { /* The retained draft remains resumable in ImportActivity. */ });
            return;
          }
          uploadCopies.current.push(file.uri);
          setUploads((previous) => ({
            ...previous,
            [id]: { file, profileId: targetProfileId },
          }));
        },
        markUploadStarted: (id) =>
          setUploads((previous) =>
            previous[id]
              ? { ...previous, [id]: { ...previous[id], started: true } }
              : previous,
          ),
        updateSample: (row) =>
          setRows((all) =>
            all.map((item) => (item.id === row.id ? row : item)),
          ),
        signOut: async (options) => {
          if (
            !options?.accountDeleted && (offlineStatus.pending > 0 || pendingBills.length > 0 ||
            queuedFiles.some((f) => f.state !== "done"))
          ) {
            const confirmed = await new Promise<boolean>((resolve) =>
              Alert.alert(
                "Unsynced changes",
                "Signing out removes changes saved only on this device. Sync first to keep them.",
                [
                  {
                    text: "Stay signed in",
                    style: "cancel",
                    onPress: () => resolve(false),
                  },
                  {
                    text: "Discard and sign out",
                    style: "destructive",
                    onPress: () => resolve(true),
                  },
                ],
                { cancelable: false },
              ),
            );
            if (!confirmed) return;
          }
          await clearWidgetSnapshot();
          bootstrapRequests.cancel("session_closed");
          pageCache.current.clear();
          await receipts?.close();
          await fileQueue?.close();
          await offline?.clear();
          await signOut();
          setData(null);
          setProfile("");
          setRows(sampleTransactions);
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useSession() {
  const value = useContext(Context);
  if (!value) throw new Error("Clover session is unavailable.");
  return value;
}
