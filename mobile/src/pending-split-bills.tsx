import { SplitBillRow } from "./split-bill-row";

import { type ReactNode } from "react";
import { suggestBillCategory } from "../../shared/split-bill-experience";
import { useEffect, useState } from "react";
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

export function ReceiptSyncProgress() {
  const { pendingBills, profileId, receipts } = useSession();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  // The foreground task ends when the bill is readable. File transfer and
  // server reconciliation continue independently and must never pin the bar.
  const row = pendingBills.find(
    (b) =>
      b.file.workspaceId === profileId && !b.error && b.evidence === undefined,
  );
  const [last, setLast] = useState<string | null>(null);
  const id = row?.file.id;
  useEffect(() => {
    if (id) {
      setLast(id);
      return;
    }
    const timer = setTimeout(() => setLast(null), 650);
    return () => clearTimeout(timer);
  }, [id]);
  if (
    !receipts ||
    (!row && (!last || pendingBills.some((b) => b.file.id === last && b.error)))
  )
    return null;
  const percent = row ? undefined : 100;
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
        <View style={{ flexDirection: "row" }}>
          {percent === undefined ? (
            <>
              <ActivityIndicator />
              <Body> Reading receipt…</Body>
            </>
          ) : (
            <ProgressLabel label="Receipt in Split Bills" value={percent} />
          )}
        </View>
        {percent !== undefined && <Progress value={percent} />}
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
  const { pendingBills, profileId, receipts } = useSession();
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
              <SplitBillRow
                demo={false}
                onOpen={() => onLocalOpen?.(row.file.id)}
                key={"local-" + row.file.id}
                bill={localBill(row)}
                people={people}
              />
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
