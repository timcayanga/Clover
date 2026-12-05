import {homeActionRow, homeActionStyle} from "./home-action-style";
import { Image, Pressable, View } from "react-native";
import { router } from "expo-router";
import { Text } from "./app-text";
import { Icon, useTheme } from "./ui";
import { quickAccessRows } from "../../shared/product-navigation";
import { moreNavigationIcon } from "./icon-assets";
import { FreeHomeBanners } from "./free-home-banners";

export function HomeQuickAccess() {
  const { colors, dark } = useTheme();
  return (
    <>
      <View accessibilityLabel="Quick Access" style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ fontFamily: "Poppins-SemiBold", fontSize: 17, color: colors.ink }}>
          Quick Access
        </Text>
        {quickAccessRows.map((items) => (
          <View key={items[0].key} style={{ flexDirection: "row" }}>
            {items.map((item) => (
              <Pressable
                key={item.key}
                accessibilityRole="link"
                onPress={() => router.navigate(item.native)}
                style={{ flex: 1, minHeight: 64, alignItems: "center", gap: 4, paddingVertical: 4, paddingHorizontal: 2 }}
              >
                {item.key === "more" ? (
                  <Image source={moreNavigationIcon} style={{ width: 36, height: 36 }} accessible={false} />
                ) : <Icon name={item.icon} size={36} />}
                <Text style={{ fontSize: 11, color: colors.ink, textAlign: "center" }}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        ))}
      </View>
      <View style={homeActionRow}>
        {(["expense", "income"] as const).map((type) => (
          <Pressable
            key={type}
            accessibilityRole="button"
            onPress={() =>
              router.push({
                pathname: "/add-transaction",
                params: { entry: "manual", type },
              })
            }
            style={{
              ...homeActionStyle,
              borderColor: type === "expense" ? "#f3acb6" : "#8fd8ad",
              backgroundColor:
                type === "expense"
                  ? dark
                    ? "#40242d"
                    : "#fff0f2"
                  : dark
                    ? "#18382b"
                    : "#e7f8ed",
              alignItems: "center",
            }}
          >
            <Text
              style={{
                color:
                  type === "expense"
                    ? dark
                      ? "#ffb5c3"
                      : "#b52e48"
                    : dark
                      ? "#a0eac2"
                      : "#14683b",
                fontFamily: "Poppins-Medium",
              }}
            >
              {type === "expense" ? "− Add Expense" : "+ Add Income"}
            </Text>
          </Pressable>
        ))}
      </View>
      <FreeHomeBanners />
    </>
  );
}
