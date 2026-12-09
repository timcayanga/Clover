"use client";
import { previewReceiptFile } from "@/lib/preview-receipt-client";
import type { AskPageContext } from "../../shared/ask-clover-page";
import "./ask-clover-entry.css";
import { useUser } from "@clerk/nextjs";
import { SplitBillEntry } from "./split-bill-entry";
import { asksForSplit, splitPrompt } from "../../shared/conversational-split";
import { askCloverExamples, formatAskExampleAmount } from "../../shared/ask-clover-examples";
import { entryExample } from "../../shared/entry-examples";

import { requestAiConsent } from "./ai-consent";
import { parseAddFormDraft, type AddFormDraft } from "../../shared/add-form-draft";
import type { EntryFormContext } from "@/lib/adviser-entry-types";
import { parseAdviserChart, type AdviserChart } from "../../shared/adviser-chart";
import { AdviserReportCard } from "./adviser-report-card";
import { createAdviserHistoryHook } from "../../shared/use-adviser-history";
import { AdviserInputTools } from "@/components/adviser-input-tools";

import { useEffect, useMemo, useRef, useState } from "react";
import { adviserFileAccept, adviserFileProblem, isAdviserText, type AdviserAttachment } from "@/lib/adviser-attachments";
import { AdviserEntryEditor } from "./adviser-entry-editor";
import { readAdviserFormContext, clearAdviserFormContext } from "./adviser-form-assist";
import { entryDraftSchema } from "@/lib/adviser-entry-schema";
import { type EntryDraft } from "@/lib/adviser-entry-types";
import { readSelectedWorkspaceId, selectedWorkspaceEventName } from "@/lib/workspace-selection";
import { resolveAdviserScope } from "@/lib/adviser-chat-scope";


import type { FormEvent, KeyboardEvent } from "react";
import Link from "next/link";
import Image from "next/image";
import { trackAdviserInteraction } from "@/lib/adviser-interactions";
import { capturePostHogClientEvent } from "@/components/posthog-analytics";
import { formatCurrencyAmount } from "@/lib/currency-format";
import type { AdviserPlanningDraft, AdviserPlanningSurface } from "@/lib/adviser-planning";

const useAdviserHistory = createAdviserHistoryHook({useEffect,useRef,useState});

export type AdviserPrompt = {
  id: string;
  group: string;
  label: string;
  prompt: string;
};

const getPromptEmoji = (group: string) => {
  const normalizedGroup = group.toLowerCase();
  if (normalizedGroup.includes("account")) return "🏦";
  if (normalizedGroup.includes("cash") || normalizedGroup.includes("budget")) return "💰";
  if (normalizedGroup.includes("recurr") || normalizedGroup.includes("bill")) return "🔁";
  if (normalizedGroup.includes("split") || normalizedGroup.includes("shared")) return "🤝";
  if (normalizedGroup.includes("goal")) return "🎯";
  if (normalizedGroup.includes("invest")) return "📈";
  if (normalizedGroup.includes("cleanup") || normalizedGroup.includes("quality")) return "🧹";
  if (normalizedGroup.includes("report") || normalizedGroup.includes("trend")) return "📊";
  if (normalizedGroup.includes("transaction") || normalizedGroup.includes("pattern") || normalizedGroup.includes("behavior")) return "🧾";
  return "💡";
};

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  visualization?: AdviserChart;
};

type AdviserUsage = {
  plan: "free" | "pro" | "premium";
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
  unlimited?: boolean;
};

type AdviserGrounding = {
  accountCount: number;
  transactionCount: number;
  historyThrough: string;
  freshness?: string;
  historyDays?: number;
  confidenceScore?: number;
  confidenceLabel?: string;
  mode?: string;
  recurringCount: number;
  budgetCount: number;
  investmentSnapshotAvailable: boolean;
};

type AdviserAction = {
  id: string;
  kind: "navigate" | "confirm";
  type: string;
  label: string;
  description: string;
  href?: string;
  payload?: Record<string, unknown>;
};

type AdviserChatProps = {
  formContext?: EntryFormContext;
  onSplit?:(instructions:string,file?:File)=>void;
  onReviewForm?: (draft:AddFormDraft)=>void;
  workspaceId?: string;
  prompts: AdviserPrompt[];
  isPro: boolean;
  storageKey?: string;
  initialPrompt?: string;
  layout?: "embedded" | "workspace";
  minimal?: boolean;
  surface?: AdviserPlanningSurface;
  pageLabel?: string;
  pageContext?: AskPageContext;
};

const adviserChatStorageKey = "clover-adviser-chat-session-v1";

const planningDraftFromAction = (action: AdviserAction): AdviserPlanningDraft | null => {
  if (action.kind !== "confirm" || (action.type !== "create_budget" && action.type !== "set_goal") || !action.payload) return null;
  const isBudget = action.type === "create_budget";
  const goalLabels: Record<string, string> = {
    save_more: "Save more",
    pay_down_debt: "Pay down debt",
    track_spending: "Track spending",
    build_emergency_fund: "Build an emergency fund",
    invest_better: "Invest better",
  };
  const title = isBudget
    ? String(action.payload.name || "New budget")
    : goalLabels[String(action.payload.goal || "")] || "New goal";
  return {
    id: action.id.replace(/^planning-/, ""),
    kind: isBudget ? "budget" : "goal",
    title,
    emoji: isBudget ? (action.payload.kind === "savings_target" ? "🌱" : "💰") : "🎯",
    summary: `${String(action.payload.cadence || (isBudget ? "monthly" : "monthly")).replaceAll("_", " ")} ${isBudget ? (action.payload.kind === "savings_target" ? "savings target" : "spending limit") : "target"}`,
    payload: action.payload,
    missingFields: [],
    ready: true,
    action: action as AdviserPlanningDraft["action"],
  };
};

const inferFeedbackGroup = (question: string) => {
  const normalized = question.toLowerCase();
  if (/goal|target|track|progress|save more|emergency fund|drift/.test(normalized)) {
    return "goals";
  }
  if (/invest|portfolio|dividend|gain|loss|snapshot|stock/.test(normalized)) {
    return "investments";
  }
  if (/uncategorized|cleanup|categor|merchant|transaction|spend|weekend|pattern|why/.test(normalized)) {
    return "behavior";
  }
  if (/bill|recurr|due|loan|balance|cash flow|budget|owe|payment|pressure|account/.test(normalized)) {
    return "cashflow";
  }
  return "cashflow";
};

function AdviserSample({ workspaceId }: { workspaceId: string }) {
  const sample = askCloverExamples[0];
  const max = Math.max(...sample.bars.map(bar => bar.amount));
  const transactions = `/transactions?workspaceId=${encodeURIComponent(workspaceId)}`;
  return (
    <details className="adviser-sample">
      <summary>Try a sample answer</summary>
      <div className="adviser-sample__content">
        <strong>Sample data</strong>
        <p><b>{sample.label}</b></p>
        <p>{sample.reply}</p>
        <ul aria-label={sample.chart}>
          {sample.bars.map(bar => (
            <li key={bar.label}>
              <span>{bar.label}</span>
              <span aria-hidden="true" className="adviser-sample__track"><i style={{ width: `${100 * bar.amount / max}%` }} /></span>
              <strong>{formatAskExampleAmount(bar.amount)}</strong>
            </li>
          ))}
        </ul>
        <details>
          <summary>{sample.recordsLabel}</summary>
          {sample.records.map(record => <p key={record}>{record}</p>)}
        </details>
        <p>Add a transaction or upload a statement. Clover will let you know when there’s enough activity for your first spending insight.</p>
        <div className="adviser-sample__actions">
          <Link href={`${transactions}&manual=1`}>Add a transaction</Link>
          <Link href={`${transactions}&import=1`}>Upload a statement</Link>
        </div>
      </div>
    </details>
  );
}

export function AdviserChat(props: AdviserChatProps) {
  const [scope, setScope] = useState("");
  const [scopeError, setScopeError] = useState("");
  const [scopeRevision, setScopeRevision] = useState(0);
  useEffect(() => {
    let controller: AbortController | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      controller?.abort(); clearTimeout(deadline);
      controller = new AbortController(); const current = controller; const signal = current.signal;
      setScope(""); setScopeError("");
      let storedWorkspaceId = "";
      try { storedWorkspaceId = readSelectedWorkspaceId(); } catch { /* Cookies and server Profile discovery remain available. */ }
      // Verify ownership before restoring any in-memory transcript. A stale
      // browser Profile selection must never reveal a previous user's chat.
      const timer = setTimeout(() => {
        if (!signal.aborted) { setScopeError("Opening Ask Clover took too long. Please retry."); current.abort(); }
      }, 15000);
      deadline = timer;
      void resolveAdviserScope({ workspaceId: props.workspaceId, storedWorkspaceId, cookie: document.cookie, signal })
        .then(next => { if (!signal.aborted) setScope(next); })
        .catch(error => { if (!signal.aborted) setScopeError(error instanceof Error ? error.message : "Unable to open Ask Clover. Please retry."); })
        .finally(() => clearTimeout(timer));
    };
    update(); window.addEventListener(selectedWorkspaceEventName,update);
    return () => { controller?.abort(); clearTimeout(deadline); window.removeEventListener(selectedWorkspaceEventName,update); };
  }, [props.workspaceId, scopeRevision]);
  return scope ? <ScopedAdviserChat key={scope} {...props} workspaceId={scope} storageKey={`${props.storageKey || adviserChatStorageKey}:${scope}`} /> : scopeError ? <div className="adviser-chat__loading"><p role="alert">{scopeError}</p><button type="button" className="button button--secondary" onClick={() => setScopeRevision(value => value + 1)}>Retry Ask Clover</button></div> : <div className="adviser-chat__loading" role="status" aria-label="Loading Ask Clover">Opening Ask Clover…</div>;
}
function ScopedAdviserChat({ prompts, storageKey = adviserChatStorageKey, initialPrompt = "", layout = "embedded", minimal = false, surface = "general", pageLabel, pageContext, workspaceId, formContext, onSplit,onReviewForm }: AdviserChatProps & {workspaceId:string}) {
  const [entryDraft,setEntryDraft] = useState<EntryDraft|null>(null);
  const [entryLocked,setEntryLocked] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [attachments,setAttachments] = useState<AdviserAttachment[]>([]);
  const [attaching,setAttaching] = useState(false);
  const { user: splitUser } = useUser();
  const files = useRef(new Map<string, File>());
  const [split, setSplit] = useState<{ instructions: string; file?: File; workspaceId: string } | null>(
    null,
  );
  useEffect(() => {
    for (const id of files.current.keys())
      if (!attachments.some((a) => a.id === id)) files.current.delete(id);
  }, [attachments]);
  const openSplit = (instructions: string) => {
    const file = attachments.length ? files.current.get(attachments[0].id) : undefined;
    if (attachments.length > 1 || (attachments.length && !file)) {
      setError("Attach one receipt for this split.");
      return;
    }
    if (onSplit) {
      onSplit(splitPrompt(instructions), file);
      return;
    }
    setSplit({ instructions: splitPrompt(instructions), file, workspaceId });
  };
  const attachmentInput = useRef<HTMLInputElement>(null);
  const attachmentActive = useRef(true);
  const attachmentBusy = useRef(false);
  useEffect(()=>{attachmentActive.current=true;return ()=>{attachmentActive.current=false;};},[]);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const aiPermissionPending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<AdviserUsage | null>(null);
  const [actions, setActions] = useState<AdviserAction[]>([]);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [grounding, setGrounding] = useState<AdviserGrounding | null>(null);
  const [suggestedPrompts, setSuggestedPrompts] = useState<AdviserPrompt[]>([]);
  const [isHydrated, setIsHydrated] = useState(false);
  const [feedbackByMessage, setFeedbackByMessage] = useState<Record<number, "helpful" | "not_helpful">>({});
  const [planningDraft, setPlanningDraft] = useState<AdviserPlanningDraft | null>(null);
  const [planningDetailsOpen, setPlanningDetailsOpen] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const visiblePrompts = useMemo(() => (suggestedPrompts.length > 0 ? suggestedPrompts : prompts).slice(0, 6), [prompts, suggestedPrompts]);
  const hasReachedLimit = usage !== null && !usage.unlimited && usage.remaining <= 0;
  const resetLabel = usage ? new Date(usage.resetsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null;

  const history = useAdviserHistory(workspaceId, true, async <T,>(path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`/api/${path}`, { cache: "no-store", ...(body ? {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)} : {}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to save chat history.");
    return data;
  }, () => crypto.randomUUID());
  const [viewedChatId,setViewedChatId] = useState<string | undefined>();
  const [historyOpen,setHistoryOpen] = useState(false);
  useEffect(() => { setIsHydrated(true); }, []);
  useEffect(() => {
    if (!history.active) return;
    setViewedChatId(history.active.id);
    setMessages(history.active.messages ?? []);setAttachments([]);setEntryDraft(null);setActions([]);setSuggestedPrompts([]);setGrounding(null);setPlanningDraft(null);setFeedbackByMessage({});setInput("");setError(null);setHistoryOpen(false);
  }, [history.active]);
  useEffect(() => {
    if (viewedChatId === history.active?.id && !isSending && !history.busy && !history.error && messages.at(-1)?.role === "assistant" && messages.at(-1)?.content.trim()) void history.save(messages);
  }, [messages, isSending, history.busy, history.error, viewedChatId, history.active?.id]);

  useEffect(() => {
    if (!isHydrated || !initialPrompt.trim()) {
      return;
    }

    setInput((current) => current.trim() ? current : initialPrompt.trim());
  }, [initialPrompt, isHydrated]);

  useEffect(() => {
    const inputElement = inputRef.current;
    if (!inputElement) {
      return;
    }

    inputElement.style.height = "auto";
    inputElement.style.height = `${Math.min(inputElement.scrollHeight, 160)}px`;
  }, [input]);


  const scrollToBottom = () => {
    const thread = threadRef.current;
    if (!thread) {
      return;
    }

    thread.scrollTo({ top: thread.scrollHeight, behavior: "smooth" });
  };

  const sendMessage = async (text: string) => {
    const trimmed = text.trim() || (attachments.length ? "Help me understand the financial information in these attached files. Ask what I want to add before drafting entries." : "");
    if (!trimmed || isSending || aiPermissionPending.current || attaching || entryLocked || history.changingConversation) {
      return;
    }

    if((onSplit||!formContext)&&asksForSplit(trimmed)){openSplit(trimmed);return;}
    aiPermissionPending.current = true;
    try {
      if (!(await requestAiConsent())) {
        setError("To use Ask Clover, enable AI processing in Settings.");
        return;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to check AI permission.");
      return;
    } finally {
      aiPermissionPending.current = false;
    }
    setError(null);
    setIsSending(true);
    setActions([]);
    capturePostHogClientEvent("adviser_question_asked", {
      prompt_source: prompts.some((prompt) => prompt.prompt === trimmed) ? "suggested_prompt" : "custom",
      message_length_bucket: trimmed.length < 40 ? "short" : trimmed.length < 160 ? "medium" : "long",
    });
    const nextMessages: ChatMessage[] = [...messages, { role: "user", content: trimmed }];
    setMessages(nextMessages);
    setInput("");

    try {
      const response = await fetch(`/api/adviser/chat?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          // Preserve a longer on-device transcript for continuity, but send
          // only the recent conversational turn window to keep request memory
          // and model input tokens bounded.
          messages: nextMessages.slice(-6).map(({role,content})=>({role,content})),
          stream: true,
          attachmentIds: attachments.map(file=>file.id),
          surface,
          pageLabel,
          pageContext,
          activeDraft: entryDraft ? undefined : planningDraft,
          entryDraft: entryDraft || undefined,
          clientDate: `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,"0")}-${String(new Date().getDate()).padStart(2,"0")}`,
          formContext: formContext ?? readAdviserFormContext(workspaceId),
        }),
      });

      if (response.ok && response.headers.get("content-type")?.includes("text/event-stream")) {
        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error("Clover did not return a readable Ask Clover response.");
        }

        const assistantIndex = nextMessages.length;
        setMessages((current) => [...current, { role: "assistant", content: "" }]);
        const decoder = new TextDecoder();
        let buffer = "";
        let streamedReply = "";
        let streamedActions: AdviserAction[] = [];
        let streamedSuggestions: AdviserPrompt[] = [];
        let streamedUsage: AdviserUsage | undefined;
        let streamedGrounding: AdviserGrounding | undefined;
        let streamedPlanningDraft: AdviserPlanningDraft | undefined;
        let streamedVisualization: AdviserChart | null = null;

        const handleEvent = (event: string) => {
          const dataLine = event.split("\n").find((line) => line.startsWith("data: "));
          if (!dataLine) {
            return;
          }
          const data = JSON.parse(dataLine.slice(6)) as { type?: string; text?: string; usage?: AdviserUsage; actions?: AdviserAction[]; suggestions?: AdviserPrompt[]; grounding?: AdviserGrounding; planningDraft?: AdviserPlanningDraft; visualization?: AdviserChart };
          if (data.type === "delta" && data.text) {
            streamedReply += data.text;
            setMessages((current) => current.map((message, index) => (index === assistantIndex ? { ...message, content: streamedReply } : message)));
          }
          if (data.type === "complete") {
            streamedActions = data.actions ?? [];
            streamedSuggestions = data.suggestions ?? [];
            streamedUsage = data.usage;
            streamedGrounding = data.grounding;
            streamedPlanningDraft = data.planningDraft;
            streamedVisualization = parseAdviserChart(data.visualization);
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
          const events = buffer.split("\n\n");
          buffer = events.pop() ?? "";
          events.forEach(handleEvent);
          if (done) {
            break;
          }
        }

        if (streamedVisualization) setMessages(current=>current.map((message,index)=>index===assistantIndex?{...message,visualization:streamedVisualization!}:message));
        if (streamedUsage) {
          setUsage(streamedUsage);
        }
        if (streamedGrounding) {
          setGrounding(streamedGrounding);
        }
        if (streamedSuggestions.length > 0) {
          setSuggestedPrompts(streamedSuggestions);
        }
        setActions(streamedActions.slice(0, 1));
        const streamedEntry = entryDraftSchema.safeParse(streamedActions.find(action => action.type === "create_entries")?.payload);
        if (streamedEntry.success) setEntryDraft(streamedEntry.data);
        const nextDraft = streamedPlanningDraft ?? streamedActions.map(planningDraftFromAction).find(Boolean) ?? null;
        if (nextDraft) {
          setPlanningDraft(nextDraft);
          setPlanningDetailsOpen(true);
        }
        window.setTimeout(scrollToBottom, 0);
        return;
      }

      const payload = (await response.json().catch(() => null)) as { error?: string; usage?: AdviserUsage; actions?: AdviserAction[]; suggestions?: AdviserPrompt[]; reply?: string; grounding?: AdviserGrounding; planningDraft?: AdviserPlanningDraft; visualization?:AdviserChart } | null;
      if (payload?.usage) {
        setUsage(payload.usage);
      }

      if (!payload) {
        throw new Error("Clover did not return an Ask Clover response.");
      }

      if (!response.ok) {
        throw new Error(payload.error ?? "Unable to get a response from Ask Clover.");
      }

      if (payload.grounding) {
        setGrounding(payload.grounding);
      }
      if (payload.suggestions?.length) {
        setSuggestedPrompts(payload.suggestions);
      }

      const reply = payload.reply?.trim() || "I could not generate a response just now.";

      setMessages((current) => [...current, { role: "assistant", content: reply, visualization: parseAdviserChart(payload.visualization) ?? undefined }]);
      const responseActions = (payload.actions ?? []).slice(0, 1);
      setActions(responseActions);
      const responseEntry = entryDraftSchema.safeParse(responseActions.find(action => action.type === "create_entries")?.payload);
      if (responseEntry.success) setEntryDraft(responseEntry.data);
      const nextDraft = payload.planningDraft ?? responseActions.map(planningDraftFromAction).find(Boolean) ?? null;
      if (nextDraft) {
        setPlanningDraft(nextDraft);
        setPlanningDetailsOpen(true);
      }
      window.setTimeout(scrollToBottom, 0);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to get a response from Ask Clover.");
    } finally {
      setIsSending(false);
    }
  };

  const completeAction = async (action: AdviserAction) => {
    if (action.kind === "navigate" && action.href) {
      window.location.href = action.href;
      return;
    }

    if (action.kind !== "confirm" || !action.payload) {
      return;
    }

    setError(null);
    if (pendingActionId) {
      return;
    }
    setPendingActionId(action.id);
    try {
      const response = await fetch("/api/adviser/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string; result?: { budget?: { id?: string }; goal?: unknown } } | null;
      if (!response.ok) {
        throw new Error(payload?.error ?? "Clover could not complete that action.");
      }

      setActions((current) => current.filter((item) => item.id !== action.id));
      if (planningDraft?.action?.id === action.id) {
        const savedHref = action.type === "create_budget" && payload?.result?.budget?.id
          ? `/budgeting?budget=${encodeURIComponent(payload.result.budget.id)}`
          : action.type === "set_goal" ? "/goals" : undefined;
        setPlanningDraft((current) => current ? {
          ...current,
          ready: false,
          action: undefined,
          savedHref,
          savedLabel: action.type === "create_budget" ? "Open budget" : "Open goal",
        } : current);
      }
      const completionMessage =
        action.type === "create_budget"
          ? "Your budget is now saved in Clover. You can ask me to adjust your plan or review how it fits your recent spending."
          : action.type === "set_goal"
            ? "Your goal is now saved in Clover. You can ask me to adjust the target or review your progress anytime."
            : `${action.label} completed. You can ask me to check the updated picture.`;
      setMessages((current) => [...current, { role: "assistant", content: completionMessage }]);
      capturePostHogClientEvent("adviser_action_completed", {
        action_type: action.type,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Clover could not complete that action.");
    } finally {
      setPendingActionId(null);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await sendMessage(input);
  };

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }

    event.preventDefault();
    void sendMessage(input);
  };

  const sendSuggestedPrompt = (prompt: AdviserPrompt) => {
    trackAdviserInteraction({
      kind: "prompt",
      group: prompt.group,
      itemId: prompt.id,
      label: prompt.label,
      pathname: window.location.pathname,
    });
    void sendMessage(prompt.prompt);
  };

  const startNewConversation = () => {
    if (entryLocked || isSending || attaching || history.busy) return;
    history.fresh();
    setAttachments([]);
    setEntryDraft(null);
    clearAdviserFormContext();
    setMessages([]);
    setActions([]);
    setSuggestedPrompts([]);
    setFeedbackByMessage({});
    setGrounding(null);
    setPlanningDraft(null);
    setPlanningDetailsOpen(false);
    setError(null);

  };

  const submitFeedback = (messageIndex: number, rating: "helpful" | "not_helpful") => {
    setFeedbackByMessage((current) => ({ ...current, [messageIndex]: rating }));
    const sourceQuestion = [...messages.slice(0, messageIndex)].reverse().find((message) => message.role === "user")?.content ?? "";
    void fetch("/api/adviser/interaction", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "feedback",
        group: inferFeedbackGroup(sourceQuestion),
        itemId: `message-${messageIndex}`,
        label: "Ask Clover answer",
        rating,
        pathname: window.location.pathname,
      }),
      keepalive: true,
    }).catch(() => null);
  };

  const attachFile = async (file?: File) => {
    if (!file || attachmentBusy.current || isSending || entryLocked) return;
    if (
      !attachments.length &&
      (onSplit || !formContext) &&
      asksForSplit(input) &&
      /^(image\/|application\/pdf)/.test(file.type)
    ) {
      const instructions = splitPrompt(input);
      if (onSplit) onSplit(instructions, file);
      else setSplit({ instructions, file, workspaceId });
      return;
    }
    const problem=adviserFileProblem(file);
    if (problem || attachments.length>=3) {setError(problem || "Attach up to three files.");return;}
    attachmentBusy.current=true;setAttaching(true);setError(null);
    try {
      const path = `/api/adviser/attachments?workspaceId=${encodeURIComponent(workspaceId)}`;
      let response: Response;
      if (isAdviserText(file)) {
        const body = new FormData();
        body.set("file", file);
        response = await fetch(path, { method: "POST", body });
      } else {
        response = await previewReceiptFile(file, path);
      }
      const data=await response.json();
      if(!response.ok) throw new Error(data.error || "Unable to attach this file.");
      if (attachmentActive.current) {
        files.current.set(data.attachment.id, file);
        setAttachments((current) => [...current, data.attachment]);
      }
    } catch(error) {if(attachmentActive.current)setError(error instanceof Error?error.message:"Unable to attach this file.");}
    finally {attachmentBusy.current=false;if(attachmentActive.current)setAttaching(false);}
  };

  const composer = (
    <form className="adviser-chat__composer" onSubmit={handleSubmit}>
      <label className="sr-only" htmlFor="adviser-chat-input">
        Ask Clover anything
      </label>
      {messages.length > 0 && visiblePrompts.length > 0 ? (
        <div className="adviser-chat__bottom-prompts" aria-label="Suggested follow-up questions">
          {visiblePrompts.slice(0, 3).map((prompt) => (
            <button
              key={`bottom-${prompt.id}`}
              type="button"
              className="adviser-chat__prompt"
              disabled={hasReachedLimit || isSending}
              onClick={() => sendSuggestedPrompt(prompt)}
            >
              <span className="adviser-chat__prompt-emoji" aria-hidden="true">{getPromptEmoji(prompt.group)}</span>
              <span>{prompt.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      {(onSplit||!formContext)&&<button type="button" className="button button-secondary" disabled={attaching||isSending||entryLocked} onClick={()=>openSplit(input)}>Split a receipt</button>}
      {attachments.length ? <div className="adviser-chat__attachments" aria-label="Attached files">{attachments.map(file=><span key={file.id}><span>{file.name}</span><button type="button" aria-label={`Remove ${file.name}`} disabled={isSending||attaching||entryLocked} onClick={()=>setAttachments(current=>current.filter(item=>item.id!==file.id))}>×</button></span>)}</div> : null}

      <div className="adviser-chat__composer-bar adviser-chat__composer-bar--files">
        <input ref={attachmentInput} type="file" accept={adviserFileAccept} hidden aria-label="Choose an Ask Clover attachment" onChange={event=>{void attachFile(event.target.files?.[0]);event.target.value="";}} />
        <button type="button" className="adviser-chat__attach" aria-label="Attach a file" title="Attach a photo up to 25 MB or a document up to 3.5 MB" disabled={hasReachedLimit||isSending||attaching||entryLocked||attachments.length>=3} onClick={()=>attachmentInput.current?.click()}>+</button>
        <textarea
          ref={inputRef}
          id="adviser-chat-input"
          rows={1}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder={minimal || formContext ? entryExample(formContext?.kind || surface) : "Ask Clover"}
          disabled={hasReachedLimit || isSending || entryLocked}
        />
        {!input.trim() && !attachments.length ? <AdviserInputTools compact disabled={hasReachedLimit || isSending || attaching || entryLocked} onText={text => setInput(current => `${current}${current ? " " : ""}${text}`)} onPhoto={file => void attachFile(file)} /> : null}
        {(input.trim() || attachments.length) ? <button type="submit" className="adviser-chat__send" aria-label="Send message" disabled={hasReachedLimit||isSending||attaching||entryLocked||history.changingConversation}>↑</button> : null}
        {attaching ? <span role="status" className="adviser-chat__status">Reading attachment…</span> : null}
        {isSending || error ? (
          <span className={`adviser-chat__status${isSending ? " adviser-chat__status--thinking" : ""}`}>
            {isSending ? (
              <><span>Thinking</span><span className="adviser-chat__thinking-dots" aria-hidden="true"><i /><i /><i /></span></>
            ) : error}
          </span>
        ) : null}
      </div>
    </form>
  );
  const planningAmount = planningDraft ? Number(planningDraft.payload.targetAmount ?? 0) : 0;
  const planningCurrency = planningDraft ? String(planningDraft.payload.currency || "PHP").toUpperCase() : "PHP";
  const planningCadence = planningDraft
    ? String(planningDraft.payload.cadence || ((planningDraft.payload.goalPlan as Record<string, unknown> | undefined)?.cadence ?? "monthly"))
    : "monthly";
  const planningCadenceLabel = planningCadence === "annual" ? "Yearly" : planningCadence === "quarterly" ? "Quarterly" : planningCadence === "biweekly" ? "Every 2 weeks" : planningCadence.charAt(0).toUpperCase() + planningCadence.slice(1);
  const nonPlanningActions = actions.filter((action) => action.id !== planningDraft?.action?.id && action.type !== "create_entries" && action.type !== "prepare_form");

  return (
    <div className={`adviser-experience adviser-experience--${layout}${minimal || formContext ? " adviser-experience--entry" : ""}`}>
      {split&&<SplitBillEntry currentUserName={splitUser?.fullName||"You"} startSplit={split} onClose={()=>setSplit(null)} onSaved={()=>{setAttachments([]);setInput("");}}/>}
      {!minimal ? <button className="button button-secondary adviser-history-toggle" type="button" aria-expanded={historyOpen} onClick={()=>setHistoryOpen(!historyOpen)}>Your chats</button> : null}
      <aside className={`adviser-history${historyOpen ? " is-open" : ""}`} aria-label="Chat history">
        <div className="adviser-history__header">
          <h2>Your Chats</h2>
          <button className="adviser-history__new" type="button" disabled={isSending||attaching||entryLocked||history.busy} onClick={startNewConversation}>+ New Chat</button>
        </div>
        {history.busy ? <p role="status">Loading or saving chat…</p> : null}
        {!history.conversations.length&&!history.busy ? <p>Your conversations will appear here.</p> : null}
        {history.conversations.map(chat=><button key={chat.id} type="button" disabled={isSending||attaching||entryLocked||history.busy} onClick={()=>void history.open(chat.id)}><span>{chat.title}</span><small>{new Date(chat.updatedAt).toLocaleDateString(undefined,{month:"short",day:"numeric"})}</small></button>)}
      </aside>
      <div className="adviser-experience__main">
      {history.error ? <p role="status">{history.error} <button type="button" onClick={()=>messages.length ? void history.save(messages) : history.retry()}>Retry</button></p> : null}
    <div className={`adviser-chat${layout === "workspace" ? " adviser-chat--workspace" : ""}${messages.length === 0 ? " adviser-chat--empty" : ""}`}>
      {(!minimal && layout === "embedded") || messages.length > 0 ? (
        <div className="adviser-chat__heading-row">
          {layout === "embedded" ? <p className="eyebrow adviser-chat__ask-label">Ask Clover</p> : <span />}
          {messages.length > 0 ? (
            <button type="button" className="adviser-chat__reset" onClick={startNewConversation}>
              New chat
            </button>
          ) : null}
        </div>
      ) : null}
      {usage && !usage.unlimited ? (
        <p className="adviser-chat__status">
          {hasReachedLimit
            ? `Your Ask Clover questions refresh on ${resetLabel}.`
            : `${usage.remaining} Ask Clover question${usage.remaining === 1 ? "" : "s"} left this month on ${usage.plan === "premium" ? "Pro" : usage.plan === "pro" ? "Plus" : "Free"}.`}
        </p>
      ) : null}
      {messages.length === 0 && !minimal ? (
        <div className="adviser-chat__welcome">
          <Image className="adviser-chat__welcome-mark" src="/assets/mascots/velvet-welcome.webp" alt="" width={128} height={116} priority />
          <div className="adviser-chat__welcome-copy">
            {layout === "workspace" ? <h2>{history.firstName.trim() ? `Hi ${history.firstName.trim()}! ` : ""}Ask Clover anything about your finances.</h2> : null}
            {layout === "embedded" ? <p className="adviser-chat__question-lead">Ask Clover anything about your finances.</p> : null}
          </div>
          {layout === "workspace" ? composer : null}
          <div className="adviser-chat__prompt-row" aria-label="Suggested questions">
            {visiblePrompts.slice(0, 4).map((prompt) => (
              <button
                key={prompt.id}
                type="button"
                className="adviser-chat__prompt"
                disabled={hasReachedLimit || isSending}
                onClick={() => sendSuggestedPrompt(prompt)}
              >
                <span className="adviser-chat__prompt-emoji" aria-hidden="true">{getPromptEmoji(prompt.group)}</span>
                <span>{prompt.label}</span>
              </button>
            ))}
          </div>
          {layout === "workspace" && surface === "general" ? <AdviserSample workspaceId={workspaceId} /> : null}
        </div>
      ) : null}
      {messages.length > 0 ? (
        <div ref={threadRef} className="adviser-chat__thread" role="log" aria-live="polite" aria-relevant="additions text">
          {messages.map((message, index) => (
            <article
              key={`${message.role}-${index}`}
              className={`adviser-chat__message adviser-chat__message--${message.role}`}
            >
              {message.role === "assistant" ? <div className="adviser-chat__author"><Image src="/assets/mascots/velvet-compact.webp" alt="" width={28} height={28} /><span>Clover</span></div> : null}
              {!message.visualization?.spendingPlan ? <p>{message.content}</p> : null}
              {message.visualization ? <AdviserReportCard chart={message.visualization} /> : null}
              {message.role === "assistant" && message.content.trim() ? (
                <div className="adviser-chat__feedback" aria-label="Rate this answer">
                  <span>Was this useful?</span>
                  <button
                    type="button"
                    className={feedbackByMessage[index] === "helpful" ? "is-selected" : ""}
                    aria-label="This answer was helpful"
                    aria-pressed={feedbackByMessage[index] === "helpful"}
                    onClick={() => submitFeedback(index, "helpful")}
                  >
                    Helpful
                  </button>
                  <button
                    type="button"
                    className={feedbackByMessage[index] === "not_helpful" ? "is-selected" : ""}
                    aria-label="This answer was not helpful"
                    aria-pressed={feedbackByMessage[index] === "not_helpful"}
                    onClick={() => submitFeedback(index, "not_helpful")}
                  >
                    Not quite
                  </button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {onReviewForm ? actions.filter(a=>a.type==="prepare_form").map(action=>{const draft=parseAddFormDraft(action.payload);return draft?<button key={action.id} className="button button-primary" type="button" onClick={()=>{onReviewForm(draft);setActions(current=>current.filter(a=>a.id!==action.id));}}>Review in Manual</button>:null;}) : null}
      {entryDraft ? <AdviserEntryEditor draft={entryDraft} onChange={setEntryDraft} onLockChange={setEntryLocked} onDiscard={() => setEntryDraft(null)} onSaved={() => { setEntryLocked(false); setEntryDraft(null); clearAdviserFormContext(); setMessages(current => [...current,{role:"assistant",content:"Your confirmed entries were saved in Clover."}]); }} /> : null}
      {planningDraft ? (
        <article className={`adviser-planning-card adviser-planning-card--${planningDraft.kind}`} aria-label={`${planningDraft.title} draft`}>
          <div className="adviser-planning-card__hero">
            <span className="adviser-planning-card__emoji" aria-hidden="true">{planningDraft.emoji}</span>
            <div>
              <span className="adviser-planning-card__status">{planningDraft.savedHref ? "Saved in Clover" : planningDraft.ready ? "Ready for your review" : "Planning draft"}</span>
              <h3>{planningDraft.title}</h3>
              <p>{planningDraft.summary}</p>
            </div>
          </div>
          <div className="adviser-planning-card__amount">
            <span>{planningDraft.kind === "budget" ? "Target amount" : "Goal target"}</span>
            <strong>{planningAmount > 0 ? formatCurrencyAmount(planningAmount, planningCurrency) : "Add an amount"}</strong>
            <small>{planningCadenceLabel}</small>
          </div>
          <button
            type="button"
            className="adviser-planning-card__details-toggle"
            aria-expanded={planningDetailsOpen}
            onClick={() => setPlanningDetailsOpen((current) => !current)}
          >
            {planningDetailsOpen ? "Hide details" : "Open details"}
          </button>
          {planningDetailsOpen ? (
            <div className="adviser-planning-card__details">
              <dl>
                <div><dt>Currency</dt><dd>{planningCurrency}</dd></div>
                <div><dt>Cadence</dt><dd>{planningCadenceLabel}</dd></div>
                {planningDraft.kind === "budget" ? <div><dt>Type</dt><dd>{planningDraft.payload.kind === "savings_target" ? "Savings target" : "Spending limit"}</dd></div> : null}
              </dl>
              {planningDraft.missingFields.length > 0 ? <p>Still needed: {planningDraft.missingFields.join(" and ")}.</p> : <p>Ask Clover to change any detail before you confirm.</p>}
            </div>
          ) : null}
          <div className="adviser-planning-card__actions">
            {planningDraft.savedHref ? <Link className="button button-primary button-small" href={planningDraft.savedHref}>{planningDraft.savedLabel ?? "Open in Clover"}</Link> : null}
            {planningDraft.action ? (
              <button
                type="button"
                className="button button-primary button-small"
                disabled={pendingActionId === planningDraft.action.id}
                onClick={() => void completeAction(planningDraft.action as AdviserAction)}
              >
                {pendingActionId === planningDraft.action.id ? "Saving..." : planningDraft.action.label}
              </button>
            ) : null}
          </div>
        </article>
      ) : null}

      {nonPlanningActions.length > 0 ? (
        <div className="adviser-chat__actions" aria-label="Suggested action">
          {nonPlanningActions.slice(0, 1).map((action) => (
            <button
              key={action.id}
              type="button"
              className="button button-primary button-small adviser-chat__action"
              disabled={pendingActionId === action.id}
              onClick={() => void completeAction(action)}
            >
              {pendingActionId === action.id ? "Saving..." : action.label}
            </button>
          ))}
        </div>
      ) : null}
      {messages.length > 0 || layout === "embedded" ? composer : null}
    </div>
    </div>
    </div>
  );
}
