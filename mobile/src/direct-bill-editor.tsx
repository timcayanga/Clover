import {router} from "expo-router";
import {checkedSplit,explainSplit,guidedItems} from "../../shared/conversational-split";
import { readOriginalReceipt } from "./offline/split-receipt-transport";
import { ReceiptSyncProgress } from "./pending-split-bills";
import { isUploadPhoto } from "../../shared/native-upload";
import { selectedUploadPartReader } from "./offline/file-storage";
import { resolveSelectedFile, fileProblem } from "./upload";
import { setLocalBillPreview } from "./local-bill-previews";
import { ApiError } from "./api";
import {finishReceiptRead} from "../../shared/receipt-refinement";
import {publishSavedBill} from "./bill-entry-events";
import { mergePeople, PeopleSuggestions, type SavedPerson } from "./split-people-field";
import * as ImagePicker from "expo-image-picker";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { useUser } from "@clerk/expo";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View, TextInput, Pressable, type ScrollViewInstance } from "react-native";
import { SplitItemGrid } from "./split-item-grid";
import {
  editableReceiptItems, receiptScope,
  suggestBillCategory,
  type SplitItem,
} from "../../shared/split-bill-experience";
import type { Transaction } from "./types";
import type { SplitGroup } from "./split-group-details";
import type { BillItem } from "./bill-details";
import { AddEntryMethods } from "./add-entry-methods";

import { removeUploadCopy } from "./upload";
import { selectedReceiptDraftId, uploadSelectedFile } from "./upload-selected-file";

import { EntryOverlay } from "./entry-overlay";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "./session";
import { Body, Field, Notice, Screen, Icon, CategoryMark, useTheme } from "./ui";
import { PlanAction, PlanHeader, Progress, ProgressLabel, usePlanData } from "./plan-ui";
import { Text } from "./app-text";
import { AccountTypeMark } from "./account-type-mark";
import { ChoiceField } from "./transaction-entry";

import { currencyMark } from "../../shared/currency-mark";

export type SavedBill = {
  id: string;
  title: string;
  note: string;
  billDate: string;
  currency: string;
  total: string;
  settlementStatus: string;
  resolved?: boolean;
  group?: { id: string; name: string } | null;
  categoryName?: string | null;
  participants?: { id: string; name: string }[];
  items?: BillItem[];
  settlement?: {
    participants: {
      id: string;
      name: string;
      paid: number;
      owed: number;
      balance: number;
    }[];
    transfers: {
      fromParticipantId: string;
      toParticipantId: string;
      fromParticipantName: string;
      toParticipantName: string;
      amount: number;
    }[];
  };
};
const emptyEntryOptions = {
  accounts: [] as {id: string; name: string; currency: string; type: string}[],
  categories: [] as {id: string; name: string}[],
};
const emptyGroupOptions = {circlePeople: [] as SavedPerson[], groups: [] as SplitGroup[], people: [] as SavedPerson[]};

type BillEntryProps = {
  onClose: () => void;
  onSaved: (bill: SavedBill, showCompletion?: boolean) => void;
  sourceTransaction?: Transaction | null;
  startSplit?:{instructions:string};
  initialMethod?: "manual" | "upload";
  context?: { circleId?: string; group?: SplitGroup; person?: string; currency?: string };
};

const OpenBillEditor = createContext<((props: BillEntryProps) => void) | null>(null);

export function BillEntryProvider({ children }: {children: ReactNode}) {
  const {profileId} = useSession();
  const [entries, setEntries] = useState<{id: number; props: BillEntryProps}[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const sequence = useRef(0);
  function open(props: BillEntryProps) {
    const id = ++sequence.current;
    setEntries(previous => [...previous, {id, props}]);
    setActive(id);
    props.onClose();
  }
  function close(id: number) {
    setEntries(previous => previous.filter(entry => entry.id !== id));
    setActive(previous => previous === id ? null : previous);
  }
  return <OpenBillEditor.Provider value={open}>{children}<ReceiptSyncProgress/>
    {entries.map(({id, props}, index) => <HostedBillEditor key={id} {...props} visible={active === id}
      offset={index * 66} setVisible={value => setActive(previous => value ? id : previous === id ? null : previous)}
      onClose={() => close(id)} onSaved={(bill, showCompletion) => {
        publishSavedBill(profileId,bill);
        props.onSaved(bill);
        if (showCompletion) setTimeout(() => close(id), 650);
        else close(id);
      }} />)}
  </OpenBillEditor.Provider>;
}

export function BillEditor(props: BillEntryProps) {
  const open = useContext(OpenBillEditor);
  const launched = useRef(false);
  useEffect(() => {
    if (open && !launched.current) { launched.current = true; open(props); }
  }, [open, props]);
  return null;
}

export function HostedBillEditor({ startSplit,sourceTransaction, context, initialMethod, onClose, onSaved, visible, setVisible, offset = 0 }: BillEntryProps & {
  visible: boolean; offset?: number; setVisible: (value: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewInstance|null>(null);
  const scrollOffset = useRef(0);
  const [errorSection,setErrorSection] = useState<"fields"|"amount"|"currency"|"date"|"people"|"items"|"payment">("fields");
  const anchors = useRef<Partial<Record<typeof errorSection, React.ComponentRef<typeof View> | null>>>({});
  const scrollToIssue = () => {
    const target=anchors.current[errorSection];
    const scroll=scrollRef.current;
    if (target && scroll) {
      target.measureInWindow((_x,y)=>scroll.measureInWindow((_sx,sy)=>scroll.scrollTo({y:Math.max(0,scrollOffset.current+y-sy-12),animated:true})));
    } else scroll?.scrollTo({y:0,animated:true});
  };
  const [guided, setGuided] = useState(!!startSplit);
  const [instructions, setInstructions] = useState(startSplit?.instructions ?? "");
  const [applied, setApplied] = useState("");
  const scopedSave = useRef(false);
  const [saved, setSaved] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const session = useSession();
  const [linkExpense, setLinkExpense] = useState(false);
  const circleId = context?.circleId;
  const circleMembers = context?.group?.members ?? [];
  const recorder = context?.group?.recorderName;
  const { colors } = useTheme();
  const [entryMode, setEntryMode] = useState(
      initialMethod ?? "manual",
    ),
    [moreDetails, setMoreDetails] = useState(false),
    [accountId, setAccountId] = useState(""),
    [categoryId, setCategoryId] = useState("");
  const [manualAttempt] = useState(() => Crypto.randomUUID());
  const attemptId = useRef<string>(manualAttempt);
  const clearLocal = () => setLocalBillPreview(manualAttempt,session.profileId,null);
  useEffect(() => () => setLocalBillPreview(manualAttempt,session.profileId,null),[manualAttempt,session.profileId]);
  const originalRows = useRef<ReturnType<typeof editableReceiptItems>>([]);
  const originalDate = useRef("");
  const activeDraft = useRef("");
  const refinementVersion = useRef(0);
  const retryDetails = useRef<() => void>(() => {});
  const [detailStatus, setDetailStatus] = useState<"idle" | "reading" | "retry">("idle");
  const interacted = useRef(false);
  const entryOptions = usePlanData("options", emptyEntryOptions);
  const savedGroups = usePlanData("together-options", emptyGroupOptions);
  const [groupId, setGroupId] = useState(context?.group?.id || "");
  const [title, setTitle] = useState(
    sourceTransaction?.merchantClean || sourceTransaction?.merchantRaw || "",
  );
  const [total, setTotal] = useState(sourceTransaction?.amount || "");
  const [currency, setCurrency] = useState(
    sourceTransaction?.currency || context?.currency || session.data?.defaultCurrency || "PHP",
  );
  const [date, setDate] = useState(
    sourceTransaction?.date.slice(0, 10) ||
      new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" }),
  );
  const { user } = useUser();
  const [addingPerson, setAddingPerson] = useState(false);
  const [pickerAtItems, setPickerAtItems] = useState(false);
  const [personName, setPersonName] = useState("");
  const peopleInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const linePeopleInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [reviewedItems, setReviewedItems] = useState<
    (Omit<SplitItem, "participantIds"> & { participantIds?: string[] })[]
  >(() => {
    const items = (sourceTransaction?.receiptLineItems ?? [])
      .filter((i) => i.amount && Number(i.amount) > 0)
      .map((i, index) => ({
        id: `receipt-${index}`,
        description: i.description,
        amount: i.amount!,
      }));
    const difference =
      Math.round(
        (Number(sourceTransaction?.amount ?? 0) -
          items.reduce((sum, i) => sum + Number(i.amount), 0)) *
          100,
      ) / 100;
    if (items.length && difference > 0)
      items.push({
        id: "receipt-charges",
        description: "Other Charges",
        amount: difference.toFixed(2),
      });
    return items;
  });
  const [receipt, setReceipt] = useState<{
    fileName: string;
    mimeType: string;
    storageKey: string;
    discount?:string;discountParts?:string[];needsReview?: boolean;
    dateSource?: "upload";
    text: string;
    confidence: number;
    items: { description: string; amount: string }[];
  } | null>(null);
  type SelectedReceipt = {uri:string;name:string;mimeType?:string;size?:number};
  const receiptRequest = useRef<AbortController | null>(null);
  const [slowRead,setSlowRead] = useState(false);
  const scanId = useRef("");
  const retryFile = useRef<SelectedReceipt | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      receiptRequest.current?.abort();
      if (retryFile.current) removeUploadCopy(retryFile.current.uri);
    };
  }, []);
  const uploadReceipt = async (source: "file" | "camera" | "library" = "file", retry?:SelectedReceipt) => {
    if (inFlight.current) return;
    if (session.demo) {
      setError(
        "Receipt upload requires signing in. You can test a manual split with sample data.",
      );
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");

    try {
      let file: { uri: string; name: string; mimeType?: string; size?: number };
      if (retry) file = retry;
      else if (source === "camera" || source === "library") {
        if (source === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted)
          throw Error(
            "Allow camera access to take a photo, or add the bill manually.",
          );
        const photo = source === "camera"
          ? await ImagePicker.launchCameraAsync({ quality: 1 })
          : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
        if (photo.canceled || !alive.current) return;
        const image = photo.assets[0];
        file = {
          uri: image.uri,
          name: image.fileName || "receipt.jpg",
          mimeType: image.mimeType || "image/jpeg",
          size: image.fileSize,
        };
      } else {
        const picked = await DocumentPicker.getDocumentAsync({
          type: ["application/pdf", "image/*"],
          copyToCacheDirectory: true,
        });
        if (picked.canceled || !alive.current) return;
        file = picked.assets[0];
      }
      if (retryFile.current && retryFile.current.uri !== file.uri) removeUploadCopy(retryFile.current.uri);
      if (!retry || !scanId.current) scanId.current = Crypto.randomUUID();
      retryFile.current = file;

      if (!alive.current) return;
      receiptRequest.current?.abort();
      const pickedAt = new Date();
      const uploadDate = [pickedAt.getFullYear(), String(pickedAt.getMonth()+1).padStart(2,"0"), String(pickedAt.getDate()).padStart(2,"0")].join("-");
      if (!guided && standalone && Platform.OS !== "web" && isUploadPhoto(file.name,file.mimeType)) {
        if (!session.receipts) throw Error("Device storage is still opening. Try again in a moment.");
        const selected = resolveSelectedFile(file);
        const problem = fileProblem(selected);
        if (problem) throw Error(problem);
        // Read the original while the encrypted queue retains the bytes.
        // Keep it alive until both readers finish, including after dismissal.
        const firstRead=readOriginalReceipt(file.uri,currency).catch(()=>({evidence:null}));
        await session.receipts.add({
          file:{id:scanId.current!,workspaceId:session.profileId,name:file.name,
            mimeType:file.mimeType || "image/jpeg",size:selected.size!,createdAt:pickedAt.toISOString(),state:"queued"},
          date:uploadDate,currency,participants,groupId:context?.group?.id,person:context?.person,
        },selectedUploadPartReader(selected),firstRead);
        retryFile.current=null;
        void firstRead.then(()=>removeUploadCopy(file.uri));
        onClose();
        return;
      }
      setSaved(false);
      setUploaded(0);
      setReading(true);
      setApplied("");
      if (!guided) setVisible(false);
      if (!alive.current) return;
      setDetailStatus("idle");
      const version = ++refinementVersion.current;
      const path = `split-bill-receipts/preview?workspaceId=${encodeURIComponent(session.profileId)}&progressive=1&scan=${scanId.current}&scope=${receiptScope(circleId,context?.group?.id,context?.person)}`;
      const controller = new AbortController();
      receiptRequest.current = controller;
      type ReceiptResult = {
        draftId?:string; attemptId?:string; refining?:boolean;
        reliableForScopedSplit?: boolean; readyForReviewableBill?: boolean;
        receiptStorageKey: string;
        preview: {
          requiresReview?: boolean;
          merchantName: string | null;
          billDate: string | null;
          currency: string;
          total: string | null;
          discount?:string|null;discountParts?:string[];serviceCharge?: string | null;
          receiptText: string;
          confidence: number;
          currencyWarning?: string | null;
          items: { description: string; amount: string }[];
        };
      };
      let hash: Promise<string> | undefined;
      const readSavedDraft = async (signal: AbortSignal) => {
        hash ??= selectedReceiptDraftId(file, session.data?.defaultCurrency || "PHP");
        const id = await hash;
        return session.request<ReceiptResult>(path + "&status=" + id + "&sameScope=1", {method:"POST", signal});
      };
      let awaitingPreview = true;
      const upload = (signal: AbortSignal) => uploadSelectedFile<ReceiptResult>(path,
        (url, options) => session.request(url, {...options, signal}), file, fraction => {
          setUploaded(previous => Math.max(previous, Math.min(1, fraction)));
        }, {currency:session.data?.defaultCurrency || "PHP", show:preview => {
          if (
            !guided &&
            awaitingPreview &&
            alive.current &&
            !signal.aborted &&
            version === refinementVersion.current
          )
            setLocalBillPreview(manualAttempt, session.profileId, preview);
        }}).finally(() => {awaitingPreview = false;});
      const result = retry ? await (async () => {
        try {
          const existing = await readSavedDraft(controller.signal);
          if (!existing.refining) return existing;
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404)) throw error;
        }
        return upload(controller.signal);
      })() : await upload(controller.signal);
      if (!alive.current) return;
      retryFile.current = null;
      removeUploadCopy(file.uri);
      const p = result.preview;
      const same = Boolean(result.draftId && activeDraft.current === result.draftId);
      const initialItems = guided?guidedItems(p):editableReceiptItems(p);
      const readyToSave = Boolean(!p.currencyWarning && p.merchantName && p.billDate && Number(p.total) > 0 && (initialItems.length || (!p.requiresReview && !p.items.length)));
      if (result.attemptId) attemptId.current = result.attemptId;
      if (!readyToSave) clearLocal();
      const mainReceipt = standalone && !context?.group && !context?.person;
      const amount = /mixed currencies|multiple currencies/i.test(p.currencyWarning ?? "") ? "" : p.total ?? "";
      const scopedReady = readyToSave && Boolean(context?.group || context?.person || circleId) &&
        Boolean(result.reliableForScopedSplit || (standalone && result.readyForReviewableBill));
      setReceipt({
        fileName: file.name,
        mimeType: file.mimeType ?? "application/octet-stream",
        ...(guided?{discount:p.discount||undefined,discountParts:p.discountParts?.length?p.discountParts:undefined}:{}),storageKey: result.receiptStorageKey,
        text: p.receiptText,
        confidence: p.confidence,
        dateSource:p.billDate ? undefined : "upload",
        needsReview:Boolean(p.requiresReview || !p.total || !initialItems.length || !p.billDate || p.currencyWarning),
        items: p.items.map((i) => ({
          ...(guided?i:{}),
          description: i.description,
          amount: i.amount,
        })),
      });
      if (!same) {
        activeDraft.current = result.draftId || "";
        originalRows.current = initialItems;
        originalDate.current = p.billDate?.slice(0,10) || uploadDate;
        interacted.current = false;
        setEntryMode("manual");
        setReviewVersion(v => v + 1);
        setMoreDetails(true);
        setReviewedItems(initialItems);
        setTitle(p.merchantName || "Receipt");
        setTotal(amount);
        if (/^[A-Z]{3}$/.test(p.currency)) setCurrency(p.currency);
        setDate(originalDate.current);
        scopedSave.current = !result.refining && (mainReceipt || scopedReady);
        if (p.currencyWarning) setError(p.currencyWarning);
      } else if (!result.refining) {
        scopedSave.current = (mainReceipt || scopedReady) && !interacted.current;
        if (!interacted.current) {
          setTotal(amount);
          setTitle(p.merchantName || "Receipt");
        }
        const previous = originalRows.current;
        if (initialItems.length) setReviewedItems(current => current === previous ? initialItems : current);
        setDate(current => current === originalDate.current ? p.billDate?.slice(0,10) || uploadDate : current);
      }

      if (result.refining && result.draftId) {
        const refine = () => {
          const controller = new AbortController();
          receiptRequest.current = controller;
          setDetailStatus("reading");
          return finishReceiptRead(
            signal => session.request<typeof result>(path + "&refine=" + result.draftId, {method:"POST",signal}),
            signal => session.request<typeof result>(path + "&status=" + result.draftId, {method:"POST",signal}),
            controller.signal,
          ).then(final => {
            if (!alive.current || refinementVersion.current !== version) return;
            if (final.draftId !== result.draftId ||
                final.preview.total !== p.total || final.preview.currency !== p.currency || final.preview.merchantName !== p.merchantName) throw Error("Receipt details changed. Retry the check.");
            const rows = guided?guidedItems(final.preview):editableReceiptItems(final.preview);
            if (rows.length) setReviewedItems(current => current === originalRows.current ? rows : current);
            setDate(current => current === originalDate.current ? final.preview.billDate?.slice(0,10) || uploadDate : current);
            const scopedReady = Boolean((circleId || context?.person || context?.group) &&
              final.preview.billDate && final.preview.merchantName && Number(final.preview.total) > 0 &&
              rows.length && !final.preview.currencyWarning &&
              (final.reliableForScopedSplit || (standalone && final.readyForReviewableBill)));
            scopedSave.current = !interacted.current && (mainReceipt || scopedReady);
            setReceipt(current => current && ({...current,...(guided?{discount:final.preview.discount||undefined,discountParts:final.preview.discountParts?.length?final.preview.discountParts:undefined}:{}), text:final.preview.receiptText, confidence:final.preview.confidence,
              dateSource:final.preview.billDate ? undefined : "upload",
              needsReview:Boolean(final.preview.requiresReview || !final.preview.billDate || final.preview.currencyWarning),
              items:final.preview.items}));
            setDetailStatus("idle");
          }).catch(() => {
            if (alive.current && refinementVersion.current === version) setDetailStatus("retry");
          });
        };
        retryDetails.current = refine;
        void refine();
      }
    } catch (e) {
      clearLocal();
      if (alive.current)
        setError(e instanceof Error ? e.message : "Receipt upload failed.");
    } finally {

      inFlight.current = false;
      if (alive.current) { setReading(false); setBusy(false); }
    }
  };
  const [names, setNames] = useState(() => circleId ? circleMembers.map(m => m.name).join("\n") :
    Array.from(
      new Set(
        [
          user?.fullName || "You",
          ...(context?.person
            ? [context.person]
            : context?.group?.members.map((m) => m.name) || []),
        ].filter(
          (n, i) => i === 0 || (!/^(you|me)$/i.test(n) && n !== user?.fullName),
        ),
      ),
    ).join("\n"),
  );
  const [payer, setPayer] = useState<number | null>(() => {if (!circleId) return 0; const i = circleMembers.findIndex(m => m.name === recorder); return i < 0 ? null : i;});
  const [multiplePayers, setMultiplePayers] = useState(false);
  const [paidAmounts, setPaidAmounts] = useState<Record<string,string>>({});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const pendingCamera=useRef(false);
  const [reviewVersion, setReviewVersion] = useState(0);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  useEffect(() => {
    if (guided && pendingCamera.current) {
      pendingCamera.current = false;
      void uploadReceipt("camera");
    }
  }, [guided, reviewVersion]);
  function guide(text: string, camera = false) {
    pendingCamera.current = camera;
    setGuided(true);
    setMoreDetails(true);
    setInstructions(text);
    setApplied("");
    setEntryMode(camera || (!reviewedItems.length && !title) ? "upload" : "manual");
    setReviewVersion((v) => v + 1);
  }
  const participants = names
    .split("\n")
    .map((name) => ({ name: name.trim() }))
    .filter((p) => p.name);
  const options = savedGroups.data ?? emptyGroupOptions;
  const suggestedPeople = mergePeople([], [...(options.people ?? []), ...(options.circlePeople ?? []), ...(options.groups ?? []).flatMap(group => group.members)].map(person => person.name), []).map(name => ({name}));
  function addNames(values: string[]) {
    setNames(current => mergePeople(current.split("\n"), values, suggestedPeople).join("\n"));
  }
  const splitPeople = participants.map((p) => ({ id: p.name, name: p.name }));
  const splitRows = reviewedItems.map((i) => ({
    ...i,
    participantIds: i.participantIds ?? participants.map((p) => p.name),
  }));
  function applySplit() {
    try {
      const plan = explainSplit(
        instructions,
        splitPeople,
        splitRows,
        total,
        !circleId && !groupId,
        circleId ? recorder : user?.fullName || "You",
      );
      setNames(plan.people.map((p) => p.name).join("\n"));
      setEntryMode("manual");
      setReviewVersion((v) => v + 1);
      setReviewedItems(plan.items);
      setMoreDetails(true);
      setApplied(instructions);
      interacted.current = true;
      setError("");
    } catch (e) {
      setError((e as Error).message);
      setErrorSection("items");
      setMoreDetails(true);
    }
  }
  const availableMembers = circleMembers.filter(m => !participants.some(p => p.name === m.name));
  const memberPicker = <ChoiceField label="Add Circle Member" initiallyOpen value="" options={availableMembers.map(m => ({value:m.name,label:m.name}))}
    onChange={name => {addNames([name]);setAddingPerson(false);}}/>;
  const nameInput = (autoFocus = false) => (
    <>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <TextInput ref={autoFocus ? linePeopleInput : peopleInput} autoFocus={autoFocus} accessibilityLabel="Person Name" placeholder="Person Name" placeholderTextColor={colors.muted}
        style={{ flex: 1, minHeight: 44, color: colors.ink, borderBottomWidth: 1, borderColor: colors.line }}
        value={personName} returnKeyType="done" onChangeText={text => {
          const parts = text.split(/[,\n]/);
          setPersonName(parts.pop() ?? "");
          if (parts.length) addNames(parts);
        }} submitBehavior="submit" onSubmitEditing={event => { addNames([event.nativeEvent.text]); setPersonName(""); setAddingPerson(false); }} />
      <Pressable accessibilityRole="button" accessibilityLabel="Add Person" onPress={() => {
        if (!personName.trim()) { (autoFocus ? linePeopleInput : peopleInput).current?.focus(); return; }
        addNames([personName]); setPersonName(""); setAddingPerson(false);
      }} style={{ padding: 10 }}><Text style={{ fontSize: 22, color: colors.teal }}>+</Text></Pressable>
    </View>
    <PeopleSuggestions draft={personName} selected={participants.map(p => p.name)} saved={suggestedPeople}
      choose={name => {addNames([name]); setPersonName(""); setAddingPerson(false);}}/>
    </>
  );
  const standalone = !circleId && !sourceTransaction && !linkExpense;
  const suggestedCategory = suggestBillCategory(title, reviewedItems.map(item => item.description))?.name;
  const inferredCategoryId = entryOptions.data?.categories.find(c => c.name === suggestedCategory)?.id;
  const save = async () => {
    if (inFlight.current) return;
    setErrorSection("fields");
    if (personName.trim()) { setErrorSection("people"); setError("Tap + to add the name before creating the bill."); return; }
    const parsedDate = new Date(`${date}T00:00:00Z`);
    const issue = !title.trim() ? ["fields","Enter a bill name."] as const
      : (!(standalone && !total) && (!/^\d+(\.\d{1,2})?$/.test(total) || Number(total) <= 0)) ? ["amount",standalone ? "Enter a positive amount or leave it blank." : "Enter a positive amount."] as const
      : !/^[A-Z]{3}$/.test(currency) ? ["currency","Enter a three-letter currency code."] as const
      : participants.length < (circleId || standalone ? 1 : 2) || new Set(participants.map(p => p.name.toLowerCase())).size !== participants.length ? ["people","Choose distinct people for the split."] as const
      : !(standalone && receipt?.needsReview && !date) && (!Number.isFinite(+parsedDate) || parsedDate.toISOString().slice(0,10) !== date) ? ["date","Enter a valid date in YYYY-MM-DD format."] as const
      : null;
    if (issue) {
      setErrorSection(issue[0]);
      if (issue[0] === "date") setMoreDetails(true);
      setError(issue[1]);
      return;
    }
    let verified=reviewedItems;
    if(guided)try{
      if(reading||detailStatus==="reading")throw Error("Wait for the receipt to finish.");
      if(instructions.trim()&&instructions!==applied)throw Error("Apply your instructions or clear them to split manually.");
      verified=checkedSplit(splitPeople,splitRows,total).items;
    }catch(e){setError((e as Error).message);setErrorSection("items");setMoreDetails(true);return;}
    if (!guided &&
      ((!standalone && receipt) || reviewedItems.length > 0) &&
      (!reviewedItems.length ||
        reviewedItems.some(
          (item) =>
            !item.description.trim() ||
            !/^\d+(\.\d{1,2})?$/.test(item.amount) ||
            Number(item.amount) <= 0,
        ) ||
        reviewedItems.reduce(
          (sum, item) => sum + Math.round(Number(item.amount) * 100),
          0,
        ) !== Math.round(Number(total) * 100))
    ) {
      setMoreDetails(true); setErrorSection("items");
      setError(
        "Review each item and include extra charges so the items match the bill total.",
      );
      return;
    }
    const contributions = participants.flatMap((person, participantIndex) => {
      const amount = paidAmounts[person.name]?.trim();
      return amount && Number(amount) !== 0 ? [{participantIndex, amount}] : [];
    });
    if (multiplePayers && (contributions.some(row => !/^\d+(\.\d{1,2})?$/.test(row.amount)) ||
      contributions.reduce((sum,row) => sum + Math.round(Number(row.amount) * 100), 0) !== Math.round(Number(total) * 100))) {
      setMoreDetails(true); setErrorSection("payment");
      setError("Enter each contribution so the amounts add up to the bill total.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const payload = {
        ...(sourceTransaction
          ? { transactionId: sourceTransaction.id }
          : {
              expense: {
                workspaceId: session.profileId,
                attemptId: attemptId.current,
                ...(standalone ? {splitOnly:true} : {}),
                accountId: accountId || null,
                categoryId: categoryId || inferredCategoryId || null,
              },
            }),
        ...(circleId ? {circleId} : {}),
        ...(groupId ? { groupId } : {}),
        title: title.trim(),
        note,
        billDate: date,
        currency,
        total,
        ...(guided?{guidedSplit:true}:{}),participants,
        paidByIndex: multiplePayers || !total ? null : payer,
        ...(multiplePayers ? {contributions} : {}),
        ...(receipt ? { receipt:{...receipt,dateSource:date === originalDate.current ? receipt.dateSource : undefined} } : {}),
        ...(reviewedItems.length
          ? {
              reviewedItems: verified.map((item) => ({
                description: item.description,
                amount: item.amount,
                participantIndexes: (
                  item.participantIds ?? participants.map((p) => p.name)
                )
                  .map((name) => participants.findIndex((p) => p.name === name))
                  .filter((i) => i >= 0),
                splitMethod: item.splitMethod ?? "equal",
                allocations: (item.allocations ?? []).map((a) => ({
                  participantIndex: participants.findIndex(
                    (p) => p.name === a.participantId,
                  ),
                  value: a.value,
                })),
              })),
            }
          : {}),
      };
      const billsPath = `split-bills?workspaceId=${encodeURIComponent(session.profileId)}`;
      const createBill = (signal?: AbortSignal) => session.request<{ bill: SavedBill }>(billsPath, {
        method: "POST", body: JSON.stringify(payload), signal,
      });
      const result = session.demo
        ? {
            bill: {
              ...payload,
              participants: payload.participants.map((p, index) => ({
                ...p,
                id: `demo-person-${index}`,
              })),
              id: `demo-${Date.now()}`,
              settlementStatus: "open",
            },
          }
        : receipt && !sourceTransaction
          ? await finishReceiptRead(
              async signal => ({...await createBill(signal), refining: false}),
              async signal => {
                const result = await session.request<{bill: SavedBill | null}>(
                  billsPath + "&receiptAttempt=" + encodeURIComponent(attemptId.current), {signal}, true);
                return {bill: result.bill, refining: !result.bill};
              },
              receiptRequest.current?.signal ?? new AbortController().signal, 5000)
          : await createBill();
      if (!result.bill) throw new Error("Could not find the saved receipt.");
      if (alive.current) {
        clearLocal();
        setSaved(true);
        onSaved(result.bill, Boolean(receipt && !visible));
        if(guided)router.push({pathname:"/split-bills",params:{billId:result.bill.id}});
      }
    } catch (e) {
      clearLocal();
      setError(e instanceof Error ? e.message : "Unable to create bill.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!guided && scopedSave.current && receipt && !reading && !busy) {
      scopedSave.current = false;
      void save();
    }
  }, [receipt, reading, busy]);
  const processing = reading || detailStatus === "reading";
  useEffect(() => {
    setSlowRead(false);
    if (visible || !processing) return;
    const timer = setTimeout(()=>setSlowRead(true),30000);
    return () => clearTimeout(timer);
  },[visible,processing,detailStatus]);
  const canStop = processing && slowRead;
  const needsAction = canStop || detailStatus === "retry" || Boolean(error && !reading && !busy);
  const retryAction = useRef<()=>void>(()=>{});
  retryAction.current = () => {
    if (canStop) receiptRequest.current?.abort();
    else if (detailStatus === "retry") retryDetails.current();
    else if (retryFile.current) void uploadReceipt("file",retryFile.current);
    else setVisible(true);
  };
  const progressPercent = saved ? 100 : reading ? 5 + Math.round(uploaded * 70) : detailStatus === "reading" ? 85 : 95;
  const showProgress = processing || busy || saved || (!guided&&scopedSave.current);
  const status = saved ? "Bill saved" : canStop ? "Taking longer than usual · Stop reading" : reading ? (uploaded < 1 ? "Uploading receipt" : "Extracting receipt details…")
    : detailStatus === "reading" ? "Checking receipt items…" : detailStatus === "retry" ? "Retry receipt check ›"
    : needsAction ? error + (retryFile.current ? " · Retry ›" : " · Review ›") : "Saving bill…";
  if (!visible) return <View style={{ position:"absolute", left:16, right:16, bottom:insets.bottom + 74 + offset, zIndex:100, alignItems:"center" }}>
    <Pressable accessibilityRole="button" disabled={!needsAction && showProgress}
      onPress={retryAction.current} style={{backgroundColor:colors.white,borderColor:colors.line,borderWidth:1,borderRadius:20,padding:16,gap:8,width:"100%",maxWidth:520,elevation:6,shadowColor:"#07343d",shadowOffset:{width:0,height:4},shadowOpacity:0.15,shadowRadius:12}}>
      {showProgress ? <View accessibilityLiveRegion="polite" style={{flexDirection:"row",alignItems:"center",gap:8}}>
        <ProgressLabel label={status} value={progressPercent}/>
      </View> : <Text accessibilityLiveRegion="polite" style={{color:error ? "#a31d35" : colors.ink}}>
        {needsAction ? status : !date ? "Check receipt date ›" : !total ? "Check receipt amount ›" : "Review receipt draft ›"}
      </Text>}
      {showProgress && <Progress value={progressPercent}/>}
    </Pressable>
  </View>;
  return (
    <EntryOverlay onClose={() => reading ? setVisible(false) : !busy && onClose()}>
    <View style={{flex:1}} onTouchStart={() => {interacted.current = true;}}>
    <Screen
      sheet scrollController={{ref:scrollRef,offset:scrollOffset}}
      onDismiss={() => {
        if (reading) setVisible(false); else if (!busy) onClose();
      }}
    >
      <PlanHeader
        title={circleId ? "Add Expense" : "Add Split Bill"}
        back={() => {
          if (reading) setVisible(false); else if (!busy) onClose();
        }}
      />



        {detailStatus === "reading" && <Text accessibilityLiveRegion="polite">Checking the line items…</Text>}
        {detailStatus === "retry" && <Pressable accessibilityRole="button" onPress={() => retryDetails.current()}>
          <Text>Retry line item check</Text>
        </Pressable>}
        {guided&&reading&&<Body>{status}</Body>}
        {sourceTransaction?null:!guided?<PlanAction title="Split with Clover" disabled={busy||reading} onPress={()=>guide(instructions)}/>:
          <View style={{gap:8}}>
            <Body>How should we split this bill?</Body>
            {!receipt&&<Body>This option uploads the receipt to Clover. For offline capture, use regular Upload and split the bill afterward.</Body>}
            <TextInput accessibilityLabel="Split instructions" multiline maxLength={4000} value={instructions} onChangeText={setInstructions}
              style={{minHeight:110,padding:12,color:colors.ink,fontFamily:"Poppins-Regular",textAlignVertical:"top"}}
              placeholder={"Split between me, Alex and Kai\nTea for Alex and Kai\nDiscount for Alex\nEverything else equally"}/>
            <Body>Use one instruction per line. For several of the same item, label it “3 × Pad Thai”. Check each share before saving.</Body>
            <PlanAction title="Apply split" tone="primary" disabled={busy||reading||detailStatus==="reading"||!reviewedItems.length||!instructions.trim()} onPress={applySplit}/>
            {applied&&applied===instructions?<Body>Split applied. Review the totals below.</Body>:null}
          </View>}
        <AddEntryMethods
          key={reviewVersion} onSplit={sourceTransaction?undefined:guide}
          initialMethod={entryMode === "manual" ? "manual" : "upload"}
          kind="split"
          disabled={busy}
          context={{
            kind: "split",
            fields: { title, amount: total, currency, date, people: names },
          }}
          onReviewForm={({ fields: f }) => {
            if (f.title !== undefined) setTitle(f.title);
            if (f.amount !== undefined) setTotal(f.amount);
            if (f.currency !== undefined) setCurrency(f.currency);
            if (f.date !== undefined) setDate(f.date);
            if (!circleId && f.people !== undefined) {
              setNames(mergePeople([user?.fullName || "You"], f.people.split(/[,\n]/), suggestedPeople).join("\n"));
              setMultiplePayers(false);
              setPayer(0);
            }
          }}
          onUploadSource={source => void uploadReceipt(source)}
        >
          <View collapsable={false} ref={v=>{anchors.current.fields=v;}}/>
          <Field
            label="Name"
            placeholder="Name"
            value={title}
            onChangeText={setTitle}
            maxLength={100}
          />
          <View collapsable={false} ref={v=>{anchors.current.amount=v;}}/>
          <Field
            label="Amount"
            placeholder="0.00"
            value={total}
            onChangeText={setTotal}
            keyboardType="decimal-pad"
          />
          <View collapsable={false} ref={v=>{anchors.current.currency=v;}}/>
          <Field label="Currency" leading={<Text>{currencyMark(currency)}</Text>} value={currency}
            onChangeText={v => { setCurrency(v.toUpperCase()); setAccountId(""); }} maxLength={3} />
          <View collapsable={false} ref={v=>{anchors.current.people=v;}}/>
          <View style={{ borderWidth: 1, borderRadius: 16, borderColor: colors.line, padding: 12, gap: 8 }}>
            <Body muted={false}>{circleId ? "People" : "People or Group"}</Body>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {!circleId && (context?.group || groupId) && <Body>{context?.group?.name ?? savedGroups.data?.groups.find(g => g.id === groupId)?.name}</Body>}
              {participants.map(({name}, index) => (
                <Pressable key={name} disabled={!circleId && index === 0} accessibilityLabel={circleId || index ? `Remove ${name}` : name}
                  onPress={() => {
                    setNames(participants.filter(p => p.name !== name).map(p => p.name).join("\n"));
                    setPayer(old => old === null ? null : old === index ? (circleId ? null : 0) : old > index ? old - 1 : old);
                    setReviewedItems(rows => rows.map(row => ({...row, participantIds: row.participantIds?.filter(id => id !== name), allocations: row.allocations?.filter(a => a.participantId !== name)})));
                  }} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, backgroundColor: ["#cff4ed","#dbeafb","#f5e2f1"][index % 3] }}>
                  <Text style={{color:"#17373c"}}>{name}{circleId || index ? " ×" : ""}</Text>
                </Pressable>
              ))}
            </View>
            {circleId ? <>
              <PlanAction title="+" disabled={!availableMembers.length} onPress={() => {setPickerAtItems(false);setAddingPerson(v => !v || pickerAtItems);}}/>
              {addingPerson && !pickerAtItems && availableMembers.length > 0 && memberPicker}
            </> : nameInput()}
            {!context?.group && (options.groups?.length ?? 0) > 0 && <ChoiceField label="Group" value={groupId}
              options={[{value:"",label:"No Group"}, ...options.groups.map((group,index) => ({
                value:group.id, label:group.name, icon:<View style={{width:16,height:16,borderRadius:8,backgroundColor:["#00abb6","#9b77bd","#ea936e","#61b497"][index % 4]}}/>,
              }))]} onChange={id => {
                setGroupId(id);
                const group = options.groups.find(g => g.id === id);
                if (group) addNames(group.members.map(m => m.name).filter(name => !/^(you|me)$/i.test(name)));
              }}/>}
          </View>
          <Pressable accessibilityLabel="More Details" accessibilityRole="button" accessibilityState={{expanded:moreDetails}} onPress={() => setMoreDetails(v => !v)}
            style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center",minHeight:44}}>
            <Body>More Details</Body><Icon line name={moreDetails ? "chevron-up" : "chevron-down"} size={18}/>
          </Pressable>
          {moreDetails ? (
            <>
              <View collapsable={false} ref={v=>{anchors.current.items=v;}}/>
              <SplitItemGrid hideInstructions flat wholeItem={circleId ? {description:title, amount:total} : undefined} equalLabel={circleId ? "Equal" : "Equally"}
                people={participants.map((p) => ({
                  id: p.name,
                  name: p.name,
                  avatarUrl:
                    /^(you|me)$/i.test(p.name) || p.name === user?.fullName
                      ? user?.imageUrl
                      : null,
                }))}
                currency={currency}
                onAddPerson={circleId && !availableMembers.length ? undefined : () => {setPickerAtItems(true);setAddingPerson(true);}}
                items={reviewedItems.map((item, index) => ({
                  ...item,
                  id: item.id ?? `new-${index}`,
                  participantIds:
                    item.participantIds ?? participants.map((p) => p.name),
                }))}
                onChange={(next) => {
                  setReviewedItems(next);
                  if (!receipt?.storageKey) setTotal(
                    next
                      .reduce(
                        (sum, item) => sum + (Number(item.amount) || 0),
                        0,
                      )
                      .toFixed(2),
                  );
                }}
              />
              {addingPerson && (circleId ? pickerAtItems && availableMembers.length > 0 && memberPicker : nameInput(true))}
              <View collapsable={false} ref={v=>{anchors.current.date=v;}}/>
              <Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} />
              {receipt ? <Body>{receipt.fileName}</Body> : null}
              <View collapsable={false} ref={v=>{anchors.current.payment=v;}}/>
              {circleId ? <ChoiceField label="Paid By" value={payer === null ? "" : participants[payer]?.name ?? ""} options={[{value:"",label:"Not Paid Yet"}, ...participants.map(p => ({value:p.name,label:p.name}))]}
                onChange={name => setPayer(name ? participants.findIndex(p => p.name === name) : null)}/> : <>
                <ChoiceField label="Paid By" value={multiplePayers ? "multiple" : payer === null ? "" : String(payer)}
                  options={[...participants.map((person,index) => ({value:String(index),label:person.name})), {value:"multiple",label:"Multiple People"}, ...(sourceTransaction ? [{value:"",label:"Not Paid Yet"}] : [])]}
                  onChange={value => {
                    setMultiplePayers(value === "multiple");
                    if (value !== "multiple") setPayer(value === "" ? null : Number(value));
                  }}/>
                {multiplePayers && participants.map(person => <View key={person.name} style={{flexDirection:"row",alignItems:"center",gap:12}}>
                  <Text style={{flex:1,color:colors.ink}}>{person.name}</Text>
                  <View style={{flex:1}}><Field accessibilityLabel={`Contribution from ${person.name} in ${currency}`} placeholder="0.00" keyboardType="decimal-pad"
                    value={paidAmounts[person.name] ?? ""} onChangeText={value => setPaidAmounts(old => ({...old,[person.name]:value}))}/></View>
                </View>)}
              </>}
              <Field
                label="Note (Optional)"
                value={note}
                onChangeText={setNote}
                maxLength={1000}
              />
              {!circleId && !sourceTransaction && <Pressable accessibilityRole="checkbox" accessibilityState={{checked:linkExpense}} onPress={()=>setLinkExpense(!linkExpense)}><Text style={{color:colors.ink}}>{linkExpense ? "☑" : "☐"} Add to Transactions</Text></Pressable>}
              <ChoiceField label="Account (Optional)" value={accountId} onChange={setAccountId}
                options={[{ value: "", label: "Cash", icon: <AccountTypeMark type="cash" size={24} /> },
                  ...(entryOptions.data?.accounts ?? []).filter(a => a.currency === currency && a.type !== "investment" && !(a.name === "Cash" && a.type === "cash")).map(a => ({value:a.id, label:a.name, icon:<AccountTypeMark type={a.type} size={24} />}))]} />
              <ChoiceField label="Category (Optional)" value={categoryId} onChange={setCategoryId}
                options={[{ value:"", label:suggestedCategory || "Other", icon:<CategoryMark name={suggestedCategory || "Other"} size={24} /> },
                  ...(entryOptions.data?.categories ?? []).filter(c => c.name !== (suggestedCategory || "Other")).map(c => ({value:c.id,label:c.name,icon:<CategoryMark name={c.name} size={24} />}))]} />
            </>
          ) : null}
          <View style={{flexDirection:"row", justifyContent:"space-between", alignItems:"center"}}>
          <PlanAction title="Cancel" disabled={busy} onPress={onClose} />
          <PlanAction
            title={circleId ? (busy ? "Saving…" : "Save Expense") : busy ? "Creating…" : "Create Bill"}
            tone="primary"
            disabled={busy}
            onPress={() => void save()}
          />
          </View>
        </AddEntryMethods>
    </Screen></View>
    {!!error && <Pressable accessibilityRole="button" accessibilityLiveRegion="assertive" onPress={scrollToIssue}
      style={{position:"absolute",left:12,right:12,bottom:Math.max(insets.bottom,12),padding:12,backgroundColor:"#a31d35",borderRadius:10}}>
      <Text style={{color:"white"}}>{error} ›</Text>
    </Pressable>}
    </EntryOverlay>
  );
}
