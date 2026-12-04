import { walletFinish } from "../../shared/account-wallet";
import { useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, Pressable, View } from "react-native";
import { Text } from "./app-text";
import { useTheme } from "./ui";
import { useAccessibilityPreferences } from "./accessibility-preferences";

const WIDTH = 88;
export function SwipeDeleteRow({ children, label, message, immediate = false, onDelete, onOpen, onSelect, onReview, disabled = false, wallet = false, flush = false, expanded = false }: {
  children: ReactNode;
  label: string;
  message?: string;
  immediate?: boolean;
  onDelete: () => Promise<void>;
  onOpen?: () => void;
  onSelect?: () => void;
  onReview?: () => void;
  disabled?: boolean;
  wallet?: boolean;
  flush?: boolean;
  expanded?: boolean;
}) {
  const { colors, dark } = useTheme();
  const { reduceMotion } = useAccessibilityPreferences();
  const x = useRef(new Animated.Value(0)).current;
  const offset = useRef(0);
  const start = useRef(0);
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef({ disabled, confirming, reduceMotion, immediate });
  latest.current = { disabled, confirming, reduceMotion, immediate };
  function settle(value: number) {
    offset.current = value;
    setOpen(value < 0);
    Animated.timing(x, { toValue: value, duration: latest.current.reduceMotion ? 0 : 160, useNativeDriver: true }).start();
  }
  const responder = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => !latest.current.disabled && !latest.current.confirming && !pending.current && Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4 && (g.dx < 0 || offset.current < 0),
    onPanResponderGrant: () => { x.stopAnimation(); start.current = offset.current; },
    onPanResponderMove: (_, g) => { offset.current = Math.max(-WIDTH, Math.min(0, start.current + g.dx)); x.setValue(offset.current); },
    onPanResponderRelease: () => settle(offset.current <= -38 ? -WIDTH : 0),
    onPanResponderTerminate: () => settle(0),
    onPanResponderTerminationRequest: () => !latest.current.immediate,
  })).current;
  function confirm() { if (pending.current || disabled) return; if (immediate) { void remove(); return; } settle(0); setConfirming(true); setError(""); }
  async function remove() {
    if ((!immediate && !confirming) || pending.current || disabled) return;
    pending.current = true; setBusy(true); setError("");
    try { await onDelete(); setConfirming(false); settle(0); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to delete. Please try again."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <View style={{ minWidth: 0, marginBottom: 0 }}>
    <View style={{ overflow: "hidden", borderTopLeftRadius: wallet ? 16 : flush ? 0 : 12, borderTopRightRadius: wallet ? 16 : flush ? 0 : 12, borderBottomLeftRadius: wallet || flush ? 0 : 12, borderBottomRightRadius: wallet || flush ? 0 : 12 }} {...responder.panHandlers}
      accessible={!disabled && !confirming && !open} accessibilityLabel={label}
      accessibilityActions={[...(onSelect ? [{name:"select",label:"Select transaction"}] : []), ...(onReview ? [{name:"review",label:"Keep or delete transaction"}] : []), ...(onOpen ? [{ name: "activate", label: "Open details" }] : []), { name: "delete", label: `Delete ${label}` }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === "delete") confirm(); else if (event.nativeEvent.actionName === "activate") onOpen?.(); else if(event.nativeEvent.actionName === "select") onSelect?.(); else if(event.nativeEvent.actionName === "review") onReview?.(); }}>
      {!disabled ? <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${label}`} accessibilityElementsHidden={!open} importantForAccessibility={open ? "yes" : "no-hide-descendants"} onPress={confirm} disabled={busy || confirming} style={{ position: "absolute", zIndex: open ? 2 : 0, right: 0, top: 0, bottom: 0, width: WIDTH, backgroundColor: "#C92B37", justifyContent: "center", alignItems: "center", padding: 8 }}><Text style={{ color: "white", fontFamily: "Poppins-SemiBold", fontSize: 13 }}>Delete</Text></Pressable> : null}
      <Animated.View style={{ backgroundColor: wallet ? walletFinish[dark ? "dark" : "light"].shell : colors.white, transform: [{ translateX: x }] }}>
        <View accessibilityElementsHidden={open || confirming} importantForAccessibility={open || confirming ? "no-hide-descendants" : "auto"} pointerEvents={open || confirming ? "none" : "auto"}>{children}</View>
        {open ? <Pressable accessibilityLabel="Close delete action" onPress={() => settle(0)} style={{ position: "absolute", inset: 0 }} /> : null}
      </Animated.View>
    </View>
    {immediate && error ? <Text accessibilityRole="alert" style={{color:colors.danger}}>{error}</Text> : null}
    {confirming ? <View style={{ borderWidth: 1, borderColor: colors.danger, borderRadius: 12, padding: 14, gap: 12, backgroundColor: colors.white }}>
      <Text style={{ color: colors.ink }}>{message ?? `Delete ${label}? This cannot be undone.`}</Text>
      {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void remove()} style={{ minHeight: 44, justifyContent: "center", borderRadius: 22, paddingHorizontal: 16, backgroundColor: "#C92B37", opacity: busy ? 0.6 : 1 }}><Text style={{ color: "white" }}>{busy ? "Deleting…" : "Confirm deletion"}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setConfirming(false); setError(""); settle(0); }} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}><Text style={{ color: colors.ink }}>Cancel</Text></Pressable>
      </View>
    </View> : null}
  </View>;
}
