import { useRef, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { moreSections } from "../../../shared/product-navigation";
import { apiBase } from "../../src/api";
import { Text } from "../../src/app-text";
import { useSession } from "../../src/session";
import { Icon, Notice, useTheme } from "../../src/ui";

export default function More() {
  const session = useSession();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function logOut() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await session.signOut();
    } catch {
      setError("Unable to log out. Please try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={{ width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16, paddingTop: 10, paddingBottom: insets.bottom + 100, gap: 12 }}>
      {moreSections.map(({ title, items }, index) => (
        <View key={title} style={{ gap: 5, paddingTop: 8, paddingBottom: 10, borderTopWidth: index ? 1 : 0, borderTopColor: colors.line }}>
          <Text accessibilityRole="header" style={{ color: colors.ink, fontFamily: "Poppins-SemiBold", fontSize: 13 }}>{title}</Text>
          <View style={{ flexDirection: "row" }}>
            {items.map((item) => (
              <Pressable
                key={item.key}
                accessibilityRole="link"
                style={{ width: "25%", minHeight: 62, alignItems: "center", gap: 4, paddingHorizontal: 2, paddingVertical: 4 }}
                onPress={() => {
                  if (item.native) router.navigate(item.native);
                  else void Linking.openURL(`${apiBase()}${item.href}`).catch(() => setError("Unable to open Help."));
                }}
              >
                <Icon name={item.icon} size={36} />
                <Text style={{ color: colors.ink, fontSize: 11, textAlign: "center" }}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={() => void logOut()}
        style={{ minHeight: 48, borderRadius: 12, backgroundColor: "#B4233B", paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 10, opacity: busy ? .7 : 1 }}
      >
        <Icon name="log-out-outline" size={22} />
        <Text style={{ color: "#FFFFFF", fontFamily: "Poppins-SemiBold" }}>
          {busy ? "Logging out…" : session.demo ? "Leave sample preview" : "Log Out"}
        </Text>
      </Pressable>
      {error ? <Notice>{error}</Notice> : null}
    </ScrollView>
  );
}
