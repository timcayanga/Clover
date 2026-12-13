import { LinearGradient } from "expo-linear-gradient";
import { StyleSheet, View } from "react-native";
import { Text } from "./app-text";
import { useTheme } from "./ui";

// Home's My Balance gradient, softened for dense summary rows.
export const summaryAccent = (dark: boolean) => ({
  border: dark ? "#29384A" : "#D4E8ED",
  divider: dark ? "#29384A" : "#DFEEF1",
  surface: dark ? "#0E1725" : "#FCFEFF",
  label: dark ? "#B0DBE3" : "#365F6A",
  ink: dark ? "#76E5F4" : "#006479",
});

export function SummaryHighlight({ dark }: { dark: boolean }) {
  return (
    <LinearGradient
      pointerEvents="none"
      colors={dark ? ["#03A8C03D", "#34D3D02E"] : ["#03A8C024", "#34D3D01A"]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 0 }}
      style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "#0E1725" : "#FFFFFF" }]}
    />
  );
}

type Metric = { label: string; value: string; negative?: boolean };

export function AccountSummaryGrid({ metrics }: { metrics: Metric[] }) {
  const { colors, dark } = useTheme();
  const accent = summaryAccent(dark);
  const wideFirst = metrics.length % 2 === 1;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", borderWidth: 1, borderColor: accent.border, borderRadius: 22, overflow: "hidden", backgroundColor: accent.surface }}>
      {metrics.map(({ label, value, negative }, index) => {
        const featured = index === 0;
        const columnIndex = wideFirst ? index - 1 : index;
        return (
          <View key={label} style={{
            width: featured && wideFirst ? "100%" : "50%", minHeight: 81, padding: 16, gap: 5,
            borderRightWidth: columnIndex % 2 === 0 ? 1 : 0,
            borderTopWidth: index >= (wideFirst ? 1 : 2) ? 1 : 0,
            borderColor: accent.divider,
          }}>
            {featured && <SummaryHighlight dark={dark} />}
            <Text style={{ fontSize: 11, fontFamily: "Poppins-Medium", color: featured ? accent.label : colors.muted }}>{label}</Text>
            <Text style={{ fontSize: 18, fontFamily: "Poppins-SemiBold", color: negative ? colors.danger : featured ? accent.ink : colors.ink }}>{value}</Text>
          </View>
        );
      })}
    </View>
  );
}
