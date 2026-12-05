import { ActivityIndicator, Pressable, View } from "react-native";
import { useUser } from "@clerk/expo";
import { Text } from "./app-text";
import { PersonAvatar } from "./person-avatar";
import { Body, CategoryMark, money, useTheme } from "./ui";
import { suggestBillCategory } from "../../shared/split-bill-experience";
import type { EditableBill } from "./bill-details";
function BillPeople({
  demo,
  ...props
}: {
  demo: boolean;
  participants: { id: string; name: string }[];
  people: { id?: string; name: string; avatarUrl?: string | null }[];
}) {
  return demo ? <BillAvatars {...props} /> : <SignedInBillAvatars {...props} />;
}
function SignedInBillAvatars(props: {
  participants: { id: string; name: string }[];
  people: { id?: string; name: string; avatarUrl?: string | null }[];
}) {
  const { user } = useUser();
  return (
    <BillAvatars
      {...props}
      ownName={user?.firstName ?? user?.fullName ?? undefined}
      ownPhoto={user?.imageUrl}
    />
  );
}
function BillAvatars({
  participants,
  people,
  ownName,
  ownPhoto,
}: {
  participants: { id: string; name: string }[];
  people: { id?: string; name: string; avatarUrl?: string | null }[];
  ownName?: string;
  ownPhoto?: string;
}) {
  return (
    <View
      accessibilityLabel={participants
        .map((p) => (/^(you|me)$/i.test(p.name) ? (ownName ?? p.name) : p.name))
        .join(", ")}
      style={{ flexDirection: "row" }}
    >
      {participants.slice(0, 5).map((person, index) => (
        <View
          key={person.id}
          style={{
            marginLeft: index ? -7 : 0,
            borderWidth: 2,
            borderColor: "white",
            borderRadius: 14,
          }}
        >
          <PersonAvatar
            name={
              /^(you|me)$/i.test(person.name)
                ? (ownName ?? person.name)
                : person.name
            }
            imageUrl={
              /^(you|me)$/i.test(person.name)
                ? ownPhoto
                : people.find(
                    (p) => p.id === person.id || p.name === person.name,
                  )?.avatarUrl
            }
            size={22}
          />
        </View>
      ))}
    </View>
  );
}
export function billListStatus(bill: EditableBill) {
  if (bill.resolved) return "resolved";
  if (
    !Number(bill.total) ||
    (bill.participants?.length ?? 0) < 2 ||
    bill.rawPayload?.receiptNeedsReview
  )
    return "open";
  return bill.settlementStatus || "open";
}

export function SplitBillRow({
  bill,
  people,
  demo,
  syncing = false,
  onOpen,
  children,
}: {
  bill: EditableBill;
  people: { id?: string; name: string; avatarUrl?: string | null }[];
  children?: React.ReactNode;
  syncing?: boolean;
  demo: boolean;
  onOpen: () => void;
}) {
  const { colors } = useTheme();
  const billMetadataStyle = { color: colors.muted, fontSize: 12 };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`View ${bill.title}${syncing ? ", syncing receipt" : ""}`}
      onPress={onOpen}
      style={{
        backgroundColor: colors.white,
        paddingHorizontal: 12,
        paddingVertical: 14,
        borderBottomWidth: 1,
        borderColor: colors.line,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        {syncing ? (
          <ActivityIndicator color={colors.teal} style={{ width: 24, height: 24 }} />
        ) : (
          <CategoryMark
            name={bill.categoryName || suggestBillCategory(bill.title)?.name}
          />
        )}
        <View style={{ flex: 1 }}>
          <Text
            style={{
              color: colors.ink,
              fontFamily: "Poppins-SemiBold",
              fontSize: 14,
            }}
          >
            {bill.title}
          </Text>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 8,
              marginTop: 4,
            }}
          >
            <Text style={billMetadataStyle}>{bill.billDate.slice(0, 10)}</Text>
            <BillPeople
              participants={bill.participants ?? []}
              people={people}
              demo={demo}
            />
            <View
              style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
            >
              {(bill.rawPayload?.receiptNeedsReview ||
                !Number(bill.total) ||
                (bill.participants?.length ?? 0) < 2) && (
                <Text accessibilityLabel="Bill needs attention">⚠️</Text>
              )}
              {(!Number(bill.total) ||
                (bill.participants?.length ?? 0) < 2) && (
                <Text style={billMetadataStyle}>
                  {Number(bill.total)
                    ? "Add people"
                    : (bill.participants?.length ?? 0) < 2
                      ? "Add amount and people"
                      : "Add amount"}
                </Text>
              )}
            </View>
          </View>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Body muted={false}>
            {Number(bill.total) ? money(bill.total, bill.currency) : "—"}
          </Body>
          <Text style={billMetadataStyle}>
            {billListStatus(bill) === "awaiting_payer"
              ? "Assign Payer"
              : billListStatus(bill)
                  .replaceAll("_", " ")
                  .replace(/^./, (c) => c.toUpperCase())}
          </Text>
        </View>
        <Text
          style={{ fontSize: 26, color: colors.ink }}
          accessibilityElementsHidden
        >
          ›
        </Text>
      </View>
      {children}
    </Pressable>
  );
}
