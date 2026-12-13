import type { CorrectionScope } from "../../shared/category-correction";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BillCalendar } from "./bill-calendar";
import { Modal, useWindowDimensions, Pressable, ScrollView, View } from "react-native";
import { currencyMark } from "../../shared/currency-mark";
import { Text, TextInput } from "./app-text";
import { Button, Card, Field, Icon, Notice, useTheme } from "./ui";
import { ChoiceField } from "./transaction-entry";
export function DetailRows({ children }: { children: ReactNode }) {
  return <Card style={{ padding: 0, gap: 0, overflow: "hidden", borderRadius: 16 }}>{children}</Card>;
}

export function RecordSummary({ icon, title, subtitle, amount, color }: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  amount: string;
  color?: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 16 }}>
      {icon}
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ fontSize: 15, fontFamily: "Poppins-SemiBold", color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 12, color: colors.muted }}>{subtitle}</Text>
      </View>
      <Text style={{ maxWidth: "42%", alignSelf: "flex-start", textAlign: "right", fontSize: 15, fontFamily: "Poppins-SemiBold", color: color ?? colors.ink }}>{amount}</Text>
    </View>
  );
}

export function RecordFact({ label, value, color }: { label: string; value: string; color?: string }) {
  const { colors } = useTheme();
  return (
    <View style={{ minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderBottomColor: colors.line }}>
      <Text style={{ color: colors.muted, fontSize: 12, width: "35%" }}>{label}</Text>
      <Text style={{ flex: 1, color: color ?? colors.ink, fontSize: 13, textAlign: "right" }}>{value}</Text>
    </View>
  );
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
  const anchor = useRef<React.ElementRef<typeof View>>(null);
  const [bounds,setBounds] = useState({x:0,y:0,w:0,h:0});
  const {width,height}=useWindowDimensions();
  useEffect(()=>{
    if(editing && editInPlace && options) anchor.current?.measureInWindow((x,y,w,h)=>setBounds({x,y,w,h}));
  },[editing,editInPlace,width,height,!!options]);
  const above = height-bounds.y-bounds.h < 200 && bounds.y > height/2;
  const menuHeight=Math.min(196,Math.max(44,(above ? bounds.y : height-bounds.y-bounds.h)-24));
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
      ) : <Pressable ref={anchor}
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
      {editing && editInPlace && options && <Modal transparent visible onRequestClose={()=>setEditing(false)}>
        <Pressable accessibilityLabel="Close options" onPress={()=>setEditing(false)} style={{flex:1}}/>
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{
          position:"absolute",left:Math.max(8,Math.min(width-158,bounds.x+bounds.w-150)),
          ...(above ? {bottom:height-bounds.y+4} : {top:bounds.y+bounds.h+4}),
          maxHeight:menuHeight,width:150,borderWidth:1,borderColor:colors.line,borderRadius:10,
          backgroundColor:colors.bg,opacity:bounds.w?1:0,elevation:5,
        }}>{options.map(option => (
        <Pressable key={option.value} accessibilityRole="button" disabled={busy}
          accessibilityState={{ selected: option.value === value }}
          onPress={() => void finishEdit(option.value)}
          style={{ minHeight: 44, paddingHorizontal: 16, alignItems: "flex-start", justifyContent: "center" }}>
          <Text style={{ color: colors.ink }}>{label === "Currency" && currencyMark(option.value)} {option.label}</Text>
        </Pressable>
      ))}</ScrollView></Modal>}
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
