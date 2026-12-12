import { useState } from "react";
import { Image } from "expo-image";
import { SvgUri } from "react-native-svg";
import { View } from "react-native";
import { rowBrandArtwork } from "../../shared/row-icon-layout";
import { apiBase } from "./api-base";
import { CategoryMark } from "./ui";
import type { Transaction } from "./types";

export function MerchantLogo({ transaction, size = 24 }: { transaction: Pick<Transaction, "merchantRaw" | "merchantClean" | "merchantLogoUrl" | "merchantLogoNameKey" | "categoryName">; size?: number }) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const path = transaction.merchantLogoUrl;
  const currentNameKey = JSON.stringify([transaction.merchantRaw ?? null, transaction.merchantClean ?? null]);
  const uri = transaction.merchantLogoNameKey === currentNameKey && path?.startsWith("/assets/") && !path.includes("..") ? `${apiBase()}${path}` : null;
  if (!uri || failedUri === uri) return <CategoryMark name={transaction.categoryName} size={size} />;
  const artwork = rowBrandArtwork(size);
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <View style={{
        width: artwork.size,
        height: artwork.size,
        borderRadius: 6,
        overflow: "hidden",
        backgroundColor: "#fff",
        transform: [{ translateY: artwork.translateY }],
      }}>
        {path?.endsWith(".svg")
          ? <SvgUri key={uri} uri={uri} width={artwork.size} height={artwork.size} onError={() => setFailedUri(uri)} />
          : <Image accessibilityLabel="" source={{ uri }} contentFit="contain" style={{ width: artwork.size, height: artwork.size }} onError={() => setFailedUri(uri)} />}
      </View>
    </View>
  );
}
