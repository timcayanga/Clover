import { SplitBillRow } from "./split-bill-row";
import { Modal } from "./adaptive-modal";
import { type ReactNode } from "react";
import { suggestBillCategory } from "../../shared/split-bill-experience";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSession } from "./session";
import { Body, Button, Notice, SectionTitle, money, useTheme } from "./ui";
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
  includeLocal = true,
  empty,
}: {
  saved: { date: string; node: ReactNode }[];
  people: People;
  groupId?: string;
  person?: string;
  search?: string;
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
              <PendingRow
                key={"local-" + row.file.id}
                row={row}
                queue={receipts}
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

function PendingRow({
  row,
  queue,
  people,
}: {
  row: PendingBill;
  queue: SplitReceiptQueue;
  people: People;
}) {
  const insets = useSafeAreaInsets();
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
    <>
      <SplitBillRow
        demo={false}
        people={people}
        onOpen={() => toggle(true)}
        bill={{
          id,
          title: fields.title,
          total: fields.total,
          currency: fields.currency,
          billDate: fields.date,
          categoryName: category?.name,
          settlementStatus: "open",
          participants: row.participants.map((p, index) => ({
            name: p.name,
            id: String(index),
          })),
          rawPayload: {
            receiptNeedsReview: !!(
              row.error ||
              issue(row) ||
              needsApproval(row)
            ),
          },
        }}
      />
      {open && (
        <Modal
          visible
          animationType="slide"
          onRequestClose={() => toggle(false)}
        >
          <View
            style={{
              flex: 1,
              backgroundColor: colors.white,
              paddingTop: insets.top + 12,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                paddingHorizontal: 16,
              }}
            >
              <SectionTitle>Bill Details</SectionTitle>
              <Button secondary title="Close" onPress={() => toggle(false)} />
            </View>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                padding: 16,
                gap: 12,
                paddingBottom: insets.bottom + 32,
              }}
            >
              <Body>{status(row, offlineStatus.online)}</Body>
              {!row.remote &&
                !row.error &&
                offlineStatus.online &&
                queue.percent(id) > 0 &&
                queue.percent(id) < 100 && (
                  <>
                    <View style={{ flexDirection: "row" }}>
                      <ProgressLabel
                        label="Uploading photo"
                        value={queue.percent(id)}
                      />
                    </View>
                    <Progress value={queue.percent(id)} />
                  </>
                )}
              {row.posting && (
                <>
                  <SectionTitle>{fields.title}</SectionTitle>
                  <Body>
                    {fields.date} · {fields.currency} {fields.total}
                  </Body>
                  {fields.items.map((item, index) => (
                    <Body key={index}>
                      {item.description} · {item.amount}
                    </Body>
                  ))}
                </>
              )}
              {row.error && !row.conflict && offlineStatus.online && (
                <Button
                  title="Retry sync"
                  secondary
                  onPress={() => void queue.run(id, true)}
                />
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
                  {category && <Body>{category.name}</Body>}
                  <SectionTitle>Line Items</SectionTitle>
                  {fields.items.map((item, index) => (
                    <View
                      key={index}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <TextInput
                        accessibilityLabel={"Item " + (index + 1)}
                        multiline
                        style={{
                          flex: 1,
                          color: colors.ink,
                          fontFamily: "Poppins-Regular",
                          fontSize: 14,
                          minHeight: 44,
                        }}
                        placeholder="Item name"
                        value={item.description}
                        onChangeText={(description) =>
                          void queue
                            .line(id, index, { description })
                            .catch(report)
                        }
                      />
                      <TextInput
                        accessibilityLabel={"Amount for item " + (index + 1)}
                        keyboardType="decimal-pad"
                        style={{
                          width: 90,
                          textAlign: "right",
                          color: colors.ink,
                          fontFamily: "Poppins-Regular",
                          fontSize: 14,
                          minHeight: 44,
                        }}
                        placeholder="0.00"
                        value={item.amount}
                        onChangeText={(amount) =>
                          void queue.line(id, index, { amount }).catch(report)
                        }
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={"Remove item " + (index + 1)}
                        style={{
                          width: 44,
                          height: 44,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                        onPress={() =>
                          void queue.line(id, index, null).catch(report)
                        }
                      >
                        <Body>×</Body>
                      </Pressable>
                    </View>
                  ))}
                  <Button
                    secondary
                    title="+ Add Line Item"
                    onPress={() => queue.line(id, -1, {}).catch(report)}
                  />
                  <SectionTitle>
                    To Pay ·{" "}
                    {fields.total && Number.isFinite(Number(fields.total))
                      ? money(fields.total, fields.currency)
                      : "—"}
                  </SectionTitle>
                  {issue(row) && <Notice>{issue(row)}</Notice>}
                  {row.participants.length > 1 && (
                    <Body>
                      Equal split ·{" "}
                      {row.participants.map((p) => p.name).join(", ")}
                    </Body>
                  )}
                  {needsApproval(row) && !issue(row) ? (
                    <Button
                      title={
                        row.participants.length > 1
                          ? "Use this split"
                          : "Use these details"
                      }
                      onPress={() =>
                        queue
                          .update(id, {}, true)
                          .then(() => toggle(false))
                          .catch(report)
                      }
                    />
                  ) : null}
                  <Button
                    secondary
                    title="Delete Bill"
                    onPress={() =>
                      Alert.alert(
                        "Delete this bill?",
                        "This removes the unsynced bill and its photo.",
                        [
                          { text: "Cancel", style: "cancel" },
                          {
                            text: "Delete",
                            style: "destructive",
                            onPress: () => queue.discard(id).catch(report),
                          },
                        ],
                      )
                    }
                  />
                </>
              )}
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
}
