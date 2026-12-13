import { View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { Text } from "./app-text";
import { useTheme } from "./ui";

export function PlanDonut({ label, percent, overLimit }: {
  label: string;
  percent: number | null;
  overLimit?: boolean;
}) {
  const { colors } = useTheme();
  const value = percent !== null && Number.isFinite(percent) ? percent : null;
  const fill = Math.min(100, Math.max(0, value ?? 0));
  const length = 2 * Math.PI * 59;
  const text = value === null ? "—" : Math.round(value) + "%";
  return (
    <View accessible accessibilityLabel={label + ", " + (value === null ? "No target" : text)}
      style={{ alignSelf: "center", alignItems: "center", justifyContent: "center", height: 140, width: 140 }}>
      <Svg height={140} width={140} style={{position: "absolute"}}>
        <Circle cx={70} cy={70} r={59} fill="none" stroke={colors.line} strokeWidth={14} />
        {fill > 0 && <Circle cx={70} cy={70} r={59} fill="none" strokeWidth={14}
          stroke={overLimit ? colors.danger : "#03a8c0"} transform="rotate(-90 70 70)"
          strokeDasharray={[length * fill / 100, length]} />}
      </Svg>
      <Text adjustsFontSizeToFit numberOfLines={1} style={{ maxWidth: 96, color: colors.ink, fontSize: 21, fontFamily: "Poppins-SemiBold" }}>{text}</Text>
    </View>
  );
}
