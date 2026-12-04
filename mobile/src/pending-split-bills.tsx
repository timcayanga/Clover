import { onBillSaved } from "./bill-entry-events";
import { suggestBillCategory } from "../../shared/split-bill-experience";
import { useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "./session";
import { Body, Button, Notice, money, useTheme } from "./ui";
import { DetailRows, InlineDetailRow } from "./inline-detail-row";
import {
  issue,
  needsApproval,
  type PendingBill,
  type SplitReceiptQueue,
} from "./offline/split-receipts";
import { Progress, ProgressLabel } from "./plan-ui";

function status(row: PendingBill, online: boolean) {
  if (row.error) return row.error;
  if (row.posting) return online ? "Saving bill…" : "Waiting to confirm sync";
  if (row.evidence === undefined) return "Reading on this device…";
  if (row.deferred) return "Close to see updated details";
  if (!online) return "Saved on this device · Syncs when connected";
  if (!row.remote) return "Syncing receipt…";
  return issue(row) || (needsApproval(row) ? "Check the split" : "Ready to sync");
}

export function ReceiptSyncProgress() {
  const { pendingBills, profileId, receipts, offlineStatus } = useSession();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [completed, setCompleted] = useState(false);
  useEffect(() => {
    const stop = onBillSaved((workspace) => {
      if (
        workspace !== profileId ||
        !pendingBills.some((b) => b.posting && b.file.workspaceId === workspace)
      )
        return;
      setCompleted(true);
    });
    return stop;
  }, [profileId, pendingBills]);
  useEffect(() => {
    if (!completed) return;
    const timer = setTimeout(() => setCompleted(false), 650);
    return () => clearTimeout(timer);
  }, [completed]);
  const row = pendingBills.find(
    (b) =>
      b.file.workspaceId === profileId &&
      !b.error &&
      (b.evidence === undefined || (offlineStatus.online && (!b.remote || b.posting))),
  );
  if ((!row && !completed) || !receipts) return null;
  const percent = !row
    ? 100
    : row.posting
      ? 95
      : row.evidence === undefined
        ? 0
        : 10 + receipts.percent(row.file.id);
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
          <ProgressLabel
            label={row ? status(row, offlineStatus.online) : "Bill saved"}
            value={percent}
          />
        </View>
        <Progress value={percent} />
      </View>
    </View>
  );
}

export function PendingSplitBills({
  groupId,
  person,
  search = "",
}: {
  groupId?: string;
  person?: string;
  search?: string;
}) {
  const { pendingBills, profileId, receipts } = useSession();
  if (!receipts) return null;
  return (
    <>
      {pendingBills
        .filter(
          (row) =>
            row.file.workspaceId === profileId &&
            (!groupId || row.groupId === groupId) &&
            (!person || row.participants.some((p) => p.name === person)) &&
            row.fields.title.toLowerCase().includes(search.toLowerCase()),
        )
        .map((row) => (
          <PendingRow key={row.file.id} row={row} queue={receipts} />
        ))}
    </>
  );
}

function PendingRow({ row, queue }: { row: PendingBill; queue: SplitReceiptQueue }) {
  const { data, offlineStatus } = useSession();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const id = row.file.id;
  const fields = row.fields;
  useEffect(() => () => queue.hold(id, false), [queue, id]);
  function toggle(next: boolean) {
    queue.hold(id, next);
    setOpen(next);
  }
  function report(e: unknown) {
    setError(e instanceof Error ? e.message : "Couldn’t save the change.");
  }
  const category = suggestBillCategory(
    fields.title,
    fields.items.map((item) => item.description),
  );
  const options = [
    ...new Set([
      fields.currency,
      ...(data?.currencyChoices ?? []).map((c) => c.code),
      "PHP",
      "USD",
      "EUR",
      "SGD",
      "GBP",
      "JPY",
    ]),
  ].map((value) => ({ value, label: value }));
  return (
    <View
      style={{
        backgroundColor: colors.white,
        padding: 12,
        gap: 8,
        borderBottomColor: colors.line,
        borderBottomWidth: 1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        disabled={row.posting || (row.evidence === undefined && !row.error)}
        onPress={() => toggle(!open)}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <Body>{fields.title}</Body>
          </View>
          <Body>{fields.total ? money(fields.total, fields.currency) : "—"}</Body>
        </View>
        <Body>
          {fields.date} · {row.error || (row.remote && (issue(row) || needsApproval(row))) ? "⚠ " : ""}
          {status(row, offlineStatus.online)}
        </Body>
      </Pressable>
      {row.error && !row.conflict && offlineStatus.online && (
        <Button title="Retry sync" secondary onPress={() => void queue.run(id, true)} />
      )}
      {error && <Notice>{error}</Notice>}
      {open && !row.posting && (
        <>
          <DetailRows>
            <InlineDetailRow
              editInPlace
              label="Name"
              value={fields.title}
              onSave={(title) => queue.update(id, { title })}
            />
            <InlineDetailRow
              editInPlace
              numeric
              label="Amount"
              value={fields.total}
              onSave={(total) => queue.update(id, { total })}
            />
            <InlineDetailRow
              editInPlace
              label="Currency"
              value={fields.currency}
              options={options}
              onSave={(currency) => queue.update(id, { currency })}
            />
            <InlineDetailRow
              editInPlace
              calendar
              label="Date"
              value={fields.date}
              onSave={(date) => queue.update(id, { date })}
            />
          </DetailRows>
          {category && <Body>Suggested category · {category.name}</Body>}
          <Body>Line Items</Body>
          {fields.items.map((item, index) => (
            <DetailRows key={index}>
              <InlineDetailRow
                editInPlace
                label="Item"
                value={item.description}
                onSave={(description) => queue.line(id, index, { description })}
              />
              <InlineDetailRow
                editInPlace
                numeric
                label="Amount"
                value={item.amount}
                onSave={(amount) => queue.line(id, index, { amount })}
              />
              <Button
                secondary
                title="Remove item"
                onPress={() => queue.line(id, index, null).catch(report)}
              />
            </DetailRows>
          ))}
          <Button
            secondary
            title="+ Add Line Item"
            onPress={() => queue.line(id, -1, {}).catch(report)}
          />
          {issue(row) && <Notice>{issue(row)}</Notice>}
          {row.participants.length > 1 && (
            <Body>Equal split · {row.participants.map((p) => p.name).join(", ")}</Body>
          )}
          {needsApproval(row) && !issue(row) ? (
            <Button
              title={row.participants.length > 1 ? "Use this split" : "Use these details"}
              onPress={() =>
                queue
                  .update(id, {}, true)
                  .then(() => toggle(false))
                  .catch(report)
              }
            />
          ) : (
            <Button title="Done" onPress={() => toggle(false)} />
          )}
          <Button
            secondary
            title="Discard draft"
            onPress={() =>
              Alert.alert("Discard this device draft?", "This removes its unsynced edits.", [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Discard",
                  style: "destructive",
                  onPress: () => queue.discard(id).catch(report),
                },
              ])
            }
          />
        </>
      )}
    </View>
  );
}
