import { SplitBillRow } from "./split-bill-row";

import { type ReactNode } from "react";
import { suggestBillCategory } from "../../shared/split-bill-experience";
import { SwipeDeleteRow } from "./swipe-delete-row";
import { ActivityIndicator, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "./session";
import { Body, useTheme } from "./ui";

import {
  issue,
  needsApproval,
  type PendingBill,
} from "./offline/split-receipts";
import { Progress, ProgressLabel } from "./plan-ui";

export function status(row: PendingBill, online: boolean) {
  if (row.error) return row.error;
  if (row.posting) return online ? "Saving bill…" : "Waiting to confirm sync";
  if (row.evidence === undefined) return "Reading on this device…";
  if (row.deferred) return "Close to see updated details";
  if (!online) return "Saved on this device · Syncs when connected";
  if (!row.remote) return "Saved on this device · Syncing in the background";
  return (
    issue(row) || (needsApproval(row) ? "Check the split" : "Ready to sync")
  );
}

// Transfer bytes measure only the upload. Reserve the final stages for
// reconciliation and the durable save, even when the first preview is usable.
function syncStage(row: PendingBill, online: boolean, uploaded: number) {
  if (row.error || row.deferred) return null;
  if (row.evidence === undefined) return { label: "Reading receipt…", value: 5 };
  if (!online) return null;
  if (row.posting) return { label: "Saving bill…", value: 95 };
  if (row.remote) return null;
  if (uploaded >= 100) return { label: "Checking receipt details…", value: 85 };
  return { label: "Syncing receipt…", value: 15 + Math.round(uploaded * 0.65) };
}

export function ReceiptSyncProgress() {
  const { pendingBills, profileId, receipts, offlineStatus } = useSession();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  if (!receipts) return null;
  const rows = pendingBills.filter(row => row.file.workspaceId === profileId);
  const opened = rows.find(row => receipts.isEditing(row.file.id));
  const stageFor = (row: PendingBill) =>
    syncStage(row, offlineStatus.online, receipts.percent(row.file.id));
  const row = opened ?? rows.find(row => stageFor(row));
  if (!row || row.error) return null;
  const stage = stageFor(row);
  if (!stage && !row.deferred) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{
        position: "absolute",
        bottom: insets.bottom + 74,
        left: 16,
        right: 16,
        alignItems: "center",
        zIndex: 90,
      }}
    >
      <View
        style={{
          width: "100%",
          maxWidth: 520,
          padding: 16,
          gap: 8,
          backgroundColor: colors.white,
          borderColor: colors.line,
          borderWidth: 1,
          borderRadius: 20,
        }}
      >
        {stage ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <ActivityIndicator color={colors.teal} />
              <ProgressLabel label={stage.label} value={stage.value} />
            </View>
            <Progress value={stage.value} />
          </>
        ) : (
          <Body>Receipt details are ready. Close Bill Details to see the updates.</Body>
        )}
      </View>
    </View>
  );
}

type People = { id?: string; name: string; avatarUrl?: string | null }[];
export function BillRows({
  saved,
  people,
  groupId,
  person,
  search = "",
  onLocalOpen,
  includeLocal = true,
  empty,
}: {
  saved: { date: string; node: ReactNode }[];
  people: People;
  groupId?: string;
  person?: string;
  search?: string;
  onLocalOpen?: (id: string) => void;
  includeLocal?: boolean;
  empty?: ReactNode;
}) {
  const { pendingBills, profileId, receipts, offlineStatus, demo } = useSession();
  const local =
    includeLocal && receipts
      ? pendingBills
          .filter(
            (row) =>
              row.file.workspaceId === profileId &&
              (!groupId || row.groupId === groupId) &&
              (!person || row.participants.some((p) => p.name === person)) &&
              row.fields.title.toLowerCase().includes(search.toLowerCase()),
          )
          .map((row) => ({
            date: row.fields.date,
            node: (
              <SwipeDeleteRow
                key={"local-" + row.file.id}
                flush
                immediate
                disabled={demo}
                label={row.fields.title || "receipt"}
                onOpen={() => onLocalOpen?.(row.file.id)}
                onDelete={() => receipts.discard(row.file.id)}
              >
                <SplitBillRow
                  demo={false}
                  syncing={Boolean(syncStage(row, offlineStatus.online, receipts.percent(row.file.id)))}
                  onOpen={() => onLocalOpen?.(row.file.id)}
                  bill={localBill(row)}
                  people={people}
                />
              </SwipeDeleteRow>
            ),
          }))
      : [];
  const rows = [...local, ...saved].sort((a, b) =>
    b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)),
  );
  return rows.length ? <View>{rows.map((r) => r.node)}</View> : <>{empty}</>;
}

export function localBill(row: PendingBill) {
  const { fields } = row;
  const participants = row.participants.map((p, index) => ({
    name: p.name,
    id: String(index),
  }));
  return {
    id: row.file.id,
    title: fields.title,
    total: fields.total,
    currency: fields.currency,
    billDate: fields.date,
    categoryName: suggestBillCategory(
      fields.title,
      fields.items.map((i) => i.description),
    )?.name,
    settlementStatus: "open",
    participants,
    rawPayload: {
      receiptNeedsReview: !!(row.error || issue(row) || needsApproval(row)),
    },
    items: fields.items.map((item, index) => ({
      ...item,
      id: item.id ?? "line-" + index,
      participantIds: item.participantIds ?? participants.map((p) => p.id),
    })),
  };
}
