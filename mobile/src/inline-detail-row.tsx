import type { CorrectionScope } from "../../shared/category-correction";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BillCalendar } from "./bill-calendar";
import { Pressable, ScrollView, View } from "react-native";
import { currencyMark } from "../../shared/currency-mark";
import { Text, TextInput } from "./app-text";
import { Button, Card, Field, Icon, Notice, useTheme } from "./ui";
import { ChoiceField } from "./transaction-entry";
export function DetailRows({ children }: { children: ReactNode }) {
  return <Card style={{ padding: 0, gap: 0, overflow: "hidden", borderRadius: 16 }}>{children}</Card>;
}

export function InlineDetailRow({
  label,
  value,
  displayValue,
  icon,
  options,
  calendar,
  numeric,
  editInPlace,
  onSave,
  futureCategoryMatch,
}: {
  label: string;
  value: string;
  displayValue?: string;
  icon?: ReactNode;
  options?: { value: string; label: string }[];
  numeric?: boolean;
  calendar?: boolean;
  editInPlace?: boolean;
  futureCategoryMatch?: string;
  onSave: (value: string, scope: CorrectionScope) => Promise<void>;
}) {
  const { colors } = useTheme();
  const [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(value),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [scope, setScope] = useState<CorrectionScope>("transaction");
  const showScope = Boolean(futureCategoryMatch && draft && draft !== value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  const saving = useRef(false);
  async function finishEdit(next: string) {
    if (saving.current) return;
    setError("");
    if (next === value) {
      setEditing(false);
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      await onSave(next, "transaction");
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save this change. Tap the field to retry.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.line }}>
      {editing && editInPlace && !options && !calendar ? (
        <View style={{minHeight:48,paddingHorizontal:12,flexDirection:"row",gap:8,alignItems:"center"}}>
          <Text style={{color:colors.muted,fontSize:12,width:70}}>{label}</Text>
          <TextInput accessibilityLabel={label} autoFocus editable={!busy} value={draft} onChangeText={setDraft} returnKeyType="done" onEndEditing={event => void finishEdit(event.nativeEvent.text)}
            keyboardType={numeric ? "decimal-pad" : "default"}
            style={{flex:1,textAlign:"right",fontSize:13,color:colors.ink}}/>
        </View>
      ) : <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Edit ${label}`}
        disabled={busy}
        onPress={() => {
          setDraft(value);
          setScope("transaction");
          setError("");
          setEditing(!editing);
        }}
        style={{
          minHeight: 48,
          paddingHorizontal: 12,
          paddingVertical: 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        }}
      >
        {icon}
        <Text style={{ color: colors.muted, fontSize: 12, width: 70 }}>
          {label}
        </Text>
        <Text
          style={{
            flex: 1,
            color: colors.ink,
            fontSize: 13,
            textAlign: "right",
          }}
        >
          {label === "Currency" ? currencyMark(value) + " " : ""}{displayValue ??
            options?.find((option) => option.value === value)?.label ??
            (value || "Not set")}
        </Text>
        <Icon line name={editInPlace && options ? (editing ? "chevron-up" : "chevron-down") : "create-outline"} size={14} />
      </Pressable>}
      {editing && calendar && <BillCalendar value={value} disabled={busy} onSelect={date => void finishEdit(date)}/>}
      {editing && editInPlace && options && <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{maxHeight:176,width:150,alignSelf:"flex-end",borderWidth:1,borderColor:colors.line,borderRadius:10,margin:8}}>{options.map(option => (
        <Pressable key={option.value} accessibilityRole="button" disabled={busy}
          accessibilityState={{ selected: option.value === value }}
          onPress={() => void finishEdit(option.value)}
          style={{ minHeight: 44, paddingHorizontal: 16, alignItems: "flex-end", justifyContent: "center" }}>
          <Text style={{ color: colors.ink }}>{label === "Currency" && currencyMark(option.value)} {option.label}</Text>
        </Pressable>
      ))}</ScrollView>}
      {editInPlace && error ? <Notice>{error}</Notice> : null}
      {editing && !editInPlace ? (
        <View style={{ padding: 12, gap: 10 }}>
          {options ? (
            <ChoiceField
              label={label}
              value={draft}
              options={options}
              onChange={value => { setDraft(value); setScope("transaction"); }}
            />
          ) : (
            <Field
              label={label}
              value={draft}
              onChangeText={setDraft}
              keyboardType={numeric ? "decimal-pad" : "default"}
              multiline={label === "Notes"}
            />
          )}
          {showScope ? <ChoiceField label="Apply category change" value={scope}
            options={[{ value: "transaction", label: "This transaction only" }, { value: "similar", label: "Apply to similar future transactions" }]}
            onChange={value => setScope(value === "similar" ? "similar" : "transaction")} /> : null}
          {showScope ? <Text style={{ color: colors.muted }}>Matches {futureCategoryMatch} in this Profile.</Text> : null}
          {error ? <Notice>{error}</Notice> : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              title={busy ? "Saving…" : "Save"}
              disabled={busy}
              onPress={() => {
                setBusy(true);
                setError("");
                void onSave(draft, showScope ? scope : "transaction")
                  .then(() => setEditing(false))
                  .catch((e) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            />
            <Button
              secondary
              title="Cancel"
              disabled={busy}
              onPress={() => setEditing(false)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
