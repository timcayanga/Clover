import { requestReceiptLocation } from "../../src/receipt-location";
import { captureReceiptLocation, receiptLocationCountryLabel, type ReceiptLocationFix, type ReceiptCaptureLocation } from "../../../shared/receipt-capture-location";
import { onImportQueued } from "../../src/import-handoff";
import { PlanHeader } from "../../src/plan-ui";
import { EntrySelector, EntryTransition } from "../../src/entry-controls";
import { FinverseConnect } from "../../src/finverse-connect";
import { beginFirstReceiptScan, reportFirstReceiptOutcome, type FirstReceiptScan } from "../../../shared/receipt-first-attempt";
import { beginTelemetry } from "../../../shared/analytics";
import { Text } from "../../src/app-text";
import { TransactionTableEntry } from "../../src/transaction-table-entry";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Platform,
  View,
  Pressable,
  Image,
} from "react-native";
import {
  Choices,
  ManualTransaction,
  TransactionChat,
  emptyTransaction,
} from "../../src/transaction-entry";
import { useSession } from "../../src/session";
import {
  fileProblem,
  resolveSelectedFile,
  removeUploadCopy,
  type SelectedFile,
} from "../../src/upload";
import {
  Body,
  Button,
  Card,
  Heading,
  Icon,
  Notice,
  Screen,
  useTheme,
} from "../../src/ui";
export default function Add({ sheet = false }: { sheet?: boolean } = {}) {
  const { colors, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const session = useSession();
  // Keep spreadsheet edits when switching back to a single transaction.
  const [tableMode, setTableMode] = useState<boolean | null>(null);
  const [tab, setTab] = useState("manual");
  const [syncVisited, setSyncVisited] = useState(false);
  const [draft, setDraft] = useState(emptyTransaction);
  const { entry, picker, importMode, type, amount, accountId, widgetCategory, widgetPanel } = useLocalSearchParams<{
    importMode?: "receipt" | "statement" | "portfolio" | "account_detail";
    entry?: string;
    type?: "expense" | "income" | "transfer";
    amount?: string;
    accountId?: string;
    widgetCategory?: string;
    widgetPanel?: "category" | "account";
    picker?: string;
  }>();
  const handledPicker = useRef(false);

  const close = () => {
    if (busy) return;
    if (sheet && router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };
  useFocusEffect(useCallback(() => onImportQueued(() => {
    if (sheet && router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  }), [sheet]));
  useEffect(() => {
    setTab(entry === "sync" ? "sync" : entry?.startsWith("upload-") ? "upload" : "manual");
    if (entry === "sync") setSyncVisited(true);
    setDraft({ ...emptyTransaction(), type: type === "income" || type === "transfer" ? type : "expense",
      amount: typeof amount === "string" && /^\d{1,12}(\.\d{0,2})?$/.test(amount) ? amount : "",
      widgetAccountId: accountId, widgetCategory, widgetPanel });
  }, [entry, type, amount, accountId, widgetCategory, widgetPanel, session.profileId]);
  const [locationFix, setLocationFix] = useState<ReceiptLocationFix | null>(null);
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationNotice, setLocationNotice] = useState("");
  const enableReceiptLocation = async () => {
    setLocationBusy(true);
    const fix = await requestReceiptLocation();
    setLocationFix(fix);
    setLocationNotice(fix ? "" : "Location unavailable. You can still scan; Clover will use receipt details or your default currency.");
    setLocationBusy(false);
  };
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [history, setHistory] = useState<
    { id: string; fileName: string; status: string; createdAt?: string; uploadedAt?: string; accountName?: string; account?: {name: string} | null; transactionCount?: number; importedCount?: number }[]
  >([]);
  useFocusEffect(
    useCallback(() => {
      let current = true;
      if (tab !== "upload") return;
      setHistory([]);
      setHistoryError("");
      setHistoryLoading(!session.demo);
      if (session.demo)
        setHistory([
          {
            id: "sample-import",
            fileName: "Sample September statement",
            status: "done",
          },
        ]);
      else
        void session
          .request<{ importFiles: typeof history }>(
            `imports?workspaceId=${encodeURIComponent(session.profileId)}`,
          )
          .then((data) => {
            if (current) { setHistory(data.importFiles.slice(0, 10)); setHistoryError(""); }
          })
          .catch(() => {
            if (current)
              setHistoryError("Recent imports could not load. You can still upload a new file.");
          }).finally(() => { if (current) setHistoryLoading(false); });
      return () => {
        current = false;
      };
    }, [session.demo, session.profileId, session.request, tab, historyRevision]),
  );
  const open = async (picked: SelectedFile, receiptCaptureLocation?: ReceiptCaptureLocation, firstReceiptScan?: FirstReceiptScan, others: SelectedFile[] = []) => {
    const files = [picked, ...others].map(asset => resolveSelectedFile(asset));
    const [file] = files;
    const discard = () => files.forEach(asset => removeUploadCopy(asset.uri));
    const problem = files.map(asset => fileProblem(asset)).find(Boolean);
    if (problem) {
      discard();
      setError(problem);
      if (firstReceiptScan) reportFirstReceiptOutcome(firstReceiptScan, "failed", undefined, "file_validation");
      return;
    }
    const preferred =
      session.data?.preferences?.defaults.defaultImportProfileId;
    const target =
      session.data?.profiles.find((p) => p.id === preferred) ??
      session.data?.profiles.find((p) => p.id === session.profileId);
    if (!target) {
      discard();
      setError("Choose a Profile before importing.");
      if (firstReceiptScan) reportFirstReceiptOutcome(firstReceiptScan, "failed", undefined, "profile_unavailable");
      return;
    }
    const continueImport = async () => {
      const id = Crypto.randomUUID();
      session.setProfileId(target.id);
      setBusy(true);
      await session
        .registerUpload(id, file, target.id, importMode, receiptCaptureLocation, Boolean(firstReceiptScan), firstReceiptScan,
          files.slice(1).map(file => ({ id: Crypto.randomUUID(), file })))
        .catch((e: Error) => {
          setError(e.message);
          if (firstReceiptScan) reportFirstReceiptOutcome(firstReceiptScan, "failed", undefined, "queue_registration");
        })
        .finally(() => setBusy(false));
    };
    if (
      target.id !== session.profileId &&
      session.data?.preferences?.review.askBeforeDifferentProfile !== false
    ) {
      Alert.alert(
        "Import into another Profile?",
        `Your default import Profile is ${target.name}. Import this file there?`,
        [
          {
            text: "Cancel",
            style: "cancel",
            onPress: () => {
              discard();
              if (firstReceiptScan) reportFirstReceiptOutcome(firstReceiptScan, "canceled");
            },
          },
          { text: `Use ${target.name}`, onPress: continueImport },
        ],
        { cancelable: false },
      );
    } else await continueImport();
  };
  const choose = async (source: "file" | "library" | "camera") => {
    if (busy) return;
    setError("");
    if (session.demo) {
      router.push({
        pathname: "/import/[id]",
        params: { id: "sample-import" },
      });
      return;
    }
    if (Platform.OS === "web") {
      setError(
        "Live uploads in this preview run on iOS and Android. Use Clover’s regular website for browser uploads.",
      );
      return;
    }
    setBusy(true);
    const finishInput = beginTelemetry("input", {
      input_method: source,
      screen: "/add",
    });
    let firstReceiptScan: FirstReceiptScan | undefined;
    try {
      if (source === "file") {
        const result = await DocumentPicker.getDocumentAsync({
          multiple: false,
          copyToCacheDirectory: true,
        });
        finishInput(result.canceled ? "canceled" : "completed");
        if (!result.canceled) { const asset = result.assets[0]; await open({ ...asset, size: asset.size ?? new File(asset.uri).size }); }
      } else {
        if (
          source === "camera" &&
          !(await ImagePicker.requestCameraPermissionsAsync()).granted
        ) {
          finishInput("failed", { reason: "permission_denied" });
          setError(
            "Camera permission is needed to photograph a receipt. You can still choose a file.",
          );
          return;
        }
        const options: ImagePicker.ImagePickerOptions = {
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 0.85,
          exif: false,
        };
        const result =
          source === "camera"
            ? await ImagePicker.launchCameraAsync(options)
            : await ImagePicker.launchImageLibraryAsync({
                ...options,
                ...(!importMode || importMode === "statement"
                  ? { allowsMultipleSelection: true, selectionLimit: 10, orderedSelection: true }
                  : {}),
              });
        finishInput(result.canceled ? "canceled" : "completed");
        if (!result.canceled) {
          firstReceiptScan = source === "camera" ? beginFirstReceiptScan() : undefined;
          const hint = source === "camera" ? captureReceiptLocation(locationFix) : null;
          if (source === "camera") setLocationFix(null);
          const [first, ...rest] = result.assets.map(asset => ({
            uri: asset.uri,
            name: asset.fileName ?? "receipt.jpg",
            mimeType: asset.mimeType ?? "image/jpeg",
            size: asset.fileSize ?? new File(asset.uri).size,
          }));
          await open(first, hint ?? undefined, firstReceiptScan, rest);
        }
      }
    } catch {
      finishInput("failed", { reason: "picker_unavailable" });
      if (firstReceiptScan) reportFirstReceiptOutcome(firstReceiptScan, "failed", undefined, "photo_preparation");
      setError("The picker could not open. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  // Onboarding and launcher shortcuts can explicitly open a picker. Consume it once.
  useEffect(() => {
    if (
      handledPicker.current ||
      !session.data?.profiles.length ||
      !["file", "camera", "library"].includes(picker ?? "")
    )
      return;
    handledPicker.current = true;
    router.setParams({ picker: undefined });
    void choose(picker as "file" | "camera" | "library");
  }, [picker, session.data]);
  const entryModeButton = (
    <Pressable accessibilityRole="button" accessibilityLabel={tableMode ? "Single entry" : "Table entry"}
      onPress={() => setTableMode(current => !current)}
      style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
      <Icon line name={tableMode ? "create-outline" : "grid-outline"} size={22} />
    </Pressable>
  );
  return (
    <View style={{ flex: 1 }}>
      <Screen sheet={sheet} onDismiss={close}>
        <PlanHeader title={entry?.startsWith("upload-") ? "Upload" : "Add Transaction"} back={close}/>
        <View
          style={{
            backgroundColor: colors.white,
            borderRadius: 24,
            padding: 18,
            gap: 16,
            minHeight: 650,
          }}
        >
          <EntrySelector value={tab} items={["manual", "ask", "upload", "sync"]} onChange={method => { setTab(method); if (method === "sync") setSyncVisited(true); }}/>
          <EntryTransition value={tab}>
          {syncVisited ? <View style={{ display: tab === "sync" ? "flex" : "none" }}><FinverseConnect mode="sync" onSynced={() => {}} /></View> : null}
          <View style={{ display: tab === "manual" ? "flex" : "none" }}>
            <View style={{ display: tableMode ? "none" : "flex" }}>
              <ManualTransaction modeButton={tableMode ? undefined : entryModeButton} draft={draft} onChange={setDraft} onSaved={() => { if (sheet && router.canGoBack()) router.back(); else router.replace("/(tabs)"); }} />
            </View>
            <View style={{ display: tableMode ? "flex" : "none" }}>
              <View style={{ alignItems: "flex-end" }}>{tableMode && entryModeButton}</View>
              {tableMode !== null && <TransactionTableEntry key={session.profileId} />}
            </View>
          </View>
          <View style={{ display: tab === "ask" ? "flex" : "none" }}>
            {tab === "ask" ? (
              <TransactionChat
                context={{ kind: "transaction", fields: { accountId: draft.accountId, currency: draft.currency, date: draft.date, type: draft.type, merchantRaw: draft.merchantRaw, amount: draft.amount } }}
                onReview={(value) => {
                  setDraft(value);
                  setTableMode(current => current === null ? null : false);
                  setTab("manual");
                }}
              />
            ) : null}
          </View>
          <View
            style={{ display: tab === "upload" ? "flex" : "none", gap: 18 }}
          >

            <View style={{ gap: 10 }}>
              {(
                [
                  ["file", "Choose files"],
                  ["camera", "Take photo"],
                  ["library", "Photo library"],
                ] as const
              ).map(([source, label]) => (
                <Pressable
                  key={source}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={() => void choose(source)}
                  style={{
                    flexDirection: "row",
                    minHeight: 80,
                    padding: 14,
                    borderWidth: 1,
                    borderColor: colors.line,
                    borderRadius: 16,
                    backgroundColor: colors.white,
                    alignItems: "center",
                    justifyContent: "flex-start",
                    gap: 14,
                  }}
                >
                  <Image
                    source={
                      source === "file"
                        ? require("../../assets/organize/upload-files.png")
                        : source === "camera"
                          ? require("../../assets/organize/upload-camera.png")
                          : require("../../assets/organize/upload-library.png")
                    }
                    style={{ width: 56, height: 56 }}
                  />
                  <Text
                    style={{
                      color: colors.ink,
                      textAlign: "center",
                      fontSize: 15,
                      fontWeight: "500",
                    }}
                  >
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Body>Password-protected PDFs are supported. Choose the PDF, then enter its password.</Body>
            <View style={{ gap: 8 }}>
              <Pressable accessibilityRole="button" disabled={locationBusy || busy || session.demo}
                onPress={() => { if (locationFix) { setLocationFix(null); setLocationNotice(""); } else void enableReceiptLocation(); }}
                style={{ minHeight: 44, justifyContent: "center" }}>
                <Text style={{ color: colors.teal, fontWeight: "500" }}>{locationBusy ? "Finding country…" : locationFix ? `Next photo: ${receiptLocationCountryLabel(locationFix.countryCode)} · Clear` : "Use location for next receipt photo"}</Text>
              </Pressable>

              {locationNotice ? <Body>{locationNotice}</Body> : null}
            </View>
            {error ? <Notice>{error}</Notice> : null}
            <Body>
              {session.demo
                ? "Sample mode shows a completed sample import. It never opens or uploads your files."
                : "Up to 25 MB"}
            </Body>
            <Body>
              Your files are protected with encrypted connections and restricted
              access. Clover never sells your data.
            </Body>
            {historyError ? <Card><Notice>{historyError}</Notice><Button secondary title="Retry recent imports" disabled={historyLoading} onPress={() => setHistoryRevision(value => value + 1)} /></Card> : null}
            {history.length > 0 && (
              <Card>
                <Body>Recent imports</Body>
                {history.map((item) => (
                  <Pressable key={item.id} accessibilityRole="button" onPress={() => router.push({pathname: "/import/[id]", params: {id: item.id}})} style={{paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.line, gap: 4}}>
                    <Text numberOfLines={1} style={{color: colors.ink, fontSize: 13}}>{item.fileName}</Text>
                    <Text style={{color: colors.muted, fontSize: 11}}>{[item.createdAt || item.uploadedAt ? new Date(item.createdAt || item.uploadedAt!).toLocaleDateString() : null, item.accountName || item.account?.name || "Account not assigned", `${item.transactionCount ?? item.importedCount ?? 0} transactions`, item.status.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())].filter(Boolean).join(" · ")}</Text>
                  </Pressable>
                ))}
              </Card>
            )}
          </View>
          </EntryTransition>
        </View>
      </Screen>
    </View>
  );
}
