import { ScrollView, View, Pressable, TextInput } from "react-native";
import { Text } from "./app-text";
import { PersonAvatar } from "./person-avatar";
import { Body, ButtonGradient, Card, Field, SectionTitle, money, useTheme } from "./ui";
import { useState } from "react";
import {
  splitItemTotals,
  splitMethods,
  type SplitItem,
  type SplitPerson,
} from "../../shared/split-bill-experience";

import {previewInstructions} from "../../shared/conversational-split";
export function SplitItemGrid({
  billTotal, selfName, hideInstructions,
  people,
  items,
  currency,
  onChange,
  adjustment = 0,
  amountsPending = false,
  onAddPerson,
  fixedItems = false,
  circleSplitControls,
  equalLabel = "Equally",
  wholeItem,
  flat = false,
}: {
  flat?: boolean;
  billTotal?: string | null;
  selfName?: string;
  hideInstructions?: boolean;
  fixedItems?: boolean;
  wholeItem?: {description:string; amount:string};
  equalLabel?: "Equal" | "Equally";
  circleSplitControls?: React.ReactNode;
  adjustment?: number;
  amountsPending?: boolean;
  onAddPerson?: () => void;
  people: SplitPerson[];
  items: SplitItem[];
  currency: string;
  onChange: (items: SplitItem[]) => void;
}) {
  const { colors } = useTheme();
  const [editingAmount, setEditingAmount] = useState<string | number | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const enabled =
    !hideInstructions && !!onChange && !!billTotal && !Math.round(adjustment * 100) && items.length > 0;
  const { plan, error } =
    enabled && prompt?.trim()
      ? previewInstructions(prompt, people, items, billTotal!, selfName)
      : { plan: null, error: "" };
  const apply = () => {
    if (plan) {
      onChange?.(plan.items);
      setPrompt(null);
    }
  };
  const totals = splitItemTotals(people, items, adjustment);
  const update = (index: number, patch: Partial<SplitItem>) =>
    onChange(
      items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  const width = Math.max(
    310,
    142 + 48 + people.length * 72 + 40 + (onAddPerson ? 44 : 0),
  );
  const Section = flat ? View : Card;
  const method = items[0]?.splitMethod ?? "equal";
  return (
    <>
      <Section>
        <SectionTitle>Line Items</SectionTitle>
        {enabled&&<View style={{gap:8}}>
          <Pressable accessibilityRole="button" style={{minHeight:44,justifyContent:"center"}} onPress={()=>setPrompt(prompt===null?"":null)}><Body>{prompt===null?"Split with Clover":"Close instructions"}</Body></Pressable>
          {prompt!==null&&<>
            <TextInput accessibilityLabel="Split instructions" multiline maxLength={4000} value={prompt} onChangeText={setPrompt} style={{color:colors.ink,minHeight:90,fontFamily:"Poppins-Regular"}} placeholder={"Tea for Alex and Kai\nEverything else equally"}/>
            {error?<Body>{error}</Body>:null}
            {plan&&<>{people.map(p=><Body key={p.id}>{p.name} · {money(String(plan.totals[p.id]/100),currency)}</Body>)}
              <Pressable accessibilityRole="button" style={{minHeight:44,justifyContent:"center"}} onPress={apply}><Body>Apply split</Body></Pressable></>}
          </>}
        </View>}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
        >
          <View style={{ width }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingVertical: 12,
              }}
            >
              <View style={{ width: 142 }}>
                <Body muted={false}>Item</Body>
              </View>
              <View style={{ width: 48, alignItems: "center" }}>
                <Body muted={false}>Qty</Body>
              </View>
              {people.map((p) => (
                <View
                  key={p.id}
                  style={{ width: 72, alignItems: "center", gap: 1 }}
                >
                  <PersonAvatar
                    name={p.name.trim().split(/\s+/)[0]}
                    imageUrl={p.avatarUrl}
                    size={32}
                  />
                  <Text
                    numberOfLines={2}
                    style={{
                      color: colors.ink,
                      fontSize: 11,
                      textAlign: "center",
                    }}
                  >
                    {p.name.trim().split(/\s+/)[0]}
                  </Text>
                </View>
              ))}
              {onAddPerson ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add Person"
                  onPress={onAddPerson}
                  style={{ width: 44, padding: 10 }}
                >
                  <Text style={{ color: colors.teal, fontSize: 24 }}>+</Text>
                </Pressable>
              ) : null}
            </View>
            {items.map((item, index) => {
              // The saved receipt display label carries the verified count.
              // Keep it intact for allocation, but edit each field separately.
              const prefix = /^([1-9]\d{0,3}) × /.exec(item.description);
              const name = item.description.slice(prefix?.[0].length ?? 0);
              const quantity = prefix?.[1] ?? "";
              const charge = /^(?:service (?:charge|fee)|tax|vat|discount|tip|rounding)$/i.test(name) || item.amount.startsWith("-");
              return (
              <View
                key={item.id ?? index}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingVertical: 10,
                  borderTopWidth: 1,
                  borderColor: colors.line,
                }}
              >
                <View style={{ width: 142, paddingRight: 10, gap: 4 }}>
                  <TextInput underlineColorAndroid="transparent"
                    accessibilityLabel={`Item ${index + 1}`}
                    editable={!fixedItems}
                    multiline
                    scrollEnabled={false}
                    placeholder="Item Name"
                    placeholderTextColor={colors.muted}
                    value={name}
                    onChangeText={(description) =>
                      update(index, { description: (prefix?.[0] ?? "") + description })
                    }
                    style={{
                      color: colors.ink,
                      fontFamily: "Poppins-Medium",
                      fontSize: 14,
                      minHeight: 32,
                    }}
                  />
                  <TextInput underlineColorAndroid="transparent"
                    accessibilityLabel={`Amount ${index + 1}`}
                    editable={!fixedItems}
                    placeholder="Amount"
                    placeholderTextColor={colors.muted}
                    onFocus={() => setEditingAmount(item.id ?? index)}
                    onBlur={() => setEditingAmount(null)}
                    value={editingAmount === (item.id ?? index) || !item.amount ? item.amount : money(item.amount, currency)}
                    keyboardType="decimal-pad"
                    onChangeText={(amount) => update(index, { amount })}
                    style={{
                      color: colors.muted,
                      fontFamily: "Poppins-Regular",
                      fontSize: 14,
                      minHeight: 32,
                    }}
                  />
                </View>
                <View style={{ width: 48, alignItems: "center" }}>
                  {charge ? <Body>—</Body> : (
                    <TextInput
                      accessibilityLabel={`Quantity for ${name || "item " + (index + 1)}`}
                      value={quantity}
                      editable={!fixedItems}
                      placeholder="—"
                      placeholderTextColor={colors.muted}
                      keyboardType="number-pad"
                      maxLength={4}
                      underlineColorAndroid="transparent"
                      onChangeText={(count) => {
                        if (count && !/^[1-9]\d{0,3}$/.test(count)) return;
                        // The amount is the extended line price, including all units.
                        update(index, {description: count ? count + " × " + name : name});
                      }}
                      style={{width:48,minHeight:44,textAlign:"center",color:colors.ink,fontFamily:"Poppins-Medium",fontSize:14}}
                    />
                  )}
                </View>
                {people.map((p) => {
                  const checked = item.participantIds.includes(p.id);
                  return (
                    <View
                      key={p.id}
                      style={{ width: 72, alignItems: "center", gap: 8 }}
                    >
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityLabel={`${item.description || `Item ${index + 1}`} for ${p.name}`}
                        accessibilityState={{ checked }}
                        onPress={() =>
                          update(index, {
                            participantIds: checked
                              ? item.participantIds.filter((id) => id !== p.id)
                              : [...item.participantIds, p.id],
                            allocations: (item.allocations ?? []).filter(
                              (a) => a.participantId !== p.id,
                            ),
                          })
                        }
                        style={{
                          width: 44,
                          height: 44,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <View
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: checked ? colors.teal : colors.line,
                            backgroundColor: checked
                              ? colors.teal
                              : colors.white,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Text style={{ color: "white" }}>
                            {checked ? "✓" : ""}
                          </Text>
                        </View>
                      </Pressable>
                      {checked &&
                      item.splitMethod &&
                      item.splitMethod !== "equal" ? (
                        <Field
                          label={`${p.name} ${item.splitMethod === "percentage" ? "%" : "amount"}`}
                          value={
                            item.allocations?.find(
                              (a) => a.participantId === p.id,
                            )?.value ?? ""
                          }
                          keyboardType="decimal-pad"
                          onChangeText={(value) =>
                            update(index, {
                              allocations: [
                                ...(item.allocations ?? []).filter(
                                  (a) => a.participantId !== p.id,
                                ),
                                { participantId: p.id, value },
                              ],
                            })
                          }
                        />
                      ) : null}
                    </View>
                  );
                })}
                {!fixedItems ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove item ${index + 1}`}
                    onPress={() =>
                      onChange(items.filter((_, i) => i !== index))
                    }
                    style={{ width: 40, padding: 10 }}
                  >
                    <Text style={{ color: colors.danger, fontSize: 20 }}>
                      ×
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              );
            })}
        {!fixedItems ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add Line Item"
            onPress={() =>
              onChange([
                ...items,
                {
                  id: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                  description: "",
                  amount: "",
                  participantIds: people.map((p) => p.id),
                  splitMethod: method,
                  allocations: [],
                },
              ])
            }
          >
            <Text style={{ color: colors.teal, paddingVertical: 12 }}>
              + Add Line Item
            </Text>
          </Pressable>
        ) : null}
            {!circleSplitControls && <View
              style={{
                flexDirection: "row",
                paddingVertical: 14,
                borderTopWidth: 1,
                borderColor: colors.line,
              }}
            >
              <View style={{ width: 190 }}>
                <Text style={{color: colors.ink, fontFamily: "Poppins-SemiBold"}}>To Pay</Text>
              </View>
              {people.map((p) => (
                <View key={p.id} style={{ width: 72 }}>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    style={{
                      color: colors.teal,
                      fontFamily: "Poppins-SemiBold",
                      fontSize: 12,
                      textAlign: "center",
                    }}
                  >
                    {amountsPending ? "—" : money(String(totals[p.id] ?? 0), currency)}
                  </Text>
                </View>
              ))}
            </View>}
          </View>
        </ScrollView>
      </Section>
      <Section>
        {circleSplitControls}
        <SectionTitle>Split Method</SectionTitle>
        <View style={{ flexDirection: "row", gap: 4 }}>
          {splitMethods.map((m) => (
            <Pressable key={m.value} accessibilityRole="button" accessibilityState={{ selected: method === m.value }}
              style={{ flex: 1, minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: 22, backgroundColor: method === m.value ? colors.teal : colors.pale }}
              onPress={() =>
                onChange(
                  items.length
                    ? items.map((item) => ({
                        ...item,
                        splitMethod: m.value,
                        allocations: [],
                      }))
                    : [
                        {
                          id: `new-${Date.now()}`,
                          description: wholeItem?.description ?? "",
                          amount: wholeItem?.amount ?? "",
                          participantIds: people.map((p) => p.id),
                          splitMethod: m.value,
                          allocations: [],
                        },
                      ],
                )
              }
            >
              {method === m.value && <ButtonGradient />}
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: method === m.value ? "white" : colors.ink, fontSize: 13 }}>
                {m.icon} {{ equal: circleSplitControls ? "Equal" : equalLabel, exact: "Amount", percentage: "Percent" }[m.value]}
              </Text>
            </Pressable>
          ))}
        </View>
      </Section>
    </>
  );
}
