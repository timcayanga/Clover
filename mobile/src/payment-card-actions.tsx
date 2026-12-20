import { useRef, useState } from "react";
import { View, Image, Text } from "react-native";
import * as Clipboard from "expo-clipboard";
import { captureRef } from "react-native-view-shot";
import { paymentCard, type CardMethod } from "../../shared/payment-card";
import { sharePayment, shareQR } from "./payment-share";
import { PlanAction } from "./plan-ui";
import { Body, Button } from "./ui";

export function PaymentCardActions({
  message,
  methods,
}: {
  message: string;
  methods: CardMethod[];
}) {
  let model;
  try {
    model = paymentCard(message, methods);
  } catch {
    return (
      <Body>
        A QR image is unavailable. Check your selected payment methods.
      </Body>
    );
  }
  return <CardPreview message={message} model={model} />;
}
function CardPreview({
  message,
  model,
}: {
  message: string;
  model: ReturnType<typeof paymentCard>;
}) {
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<Record<number, string>>({});
  const [width, setWidth] = useState(0);
  const ready =
    width > 0 && model.codes.every(({ uri }, i) => loaded[i] === uri);
  async function send(mode: "share" | "card" | "image" | "text") {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (mode === "text") {
        if (!(await Clipboard.setStringAsync(message))) throw Error();
        setNotice(
          "Request copied. Use Copy payment card to paste the QR codes.",
        );
        return;
      }
      if (!ready) return;
      const png = await captureRef(ref, { format: "png", result: "base64" });
      const uri = "data:image/png;base64," + png;
      if (mode === "image") {
        await Clipboard.setImageAsync(png);
        setNotice("Payment card copied. Paste it into Messenger.");
      } else if (mode === "card") await shareQR(uri);
      else await sharePayment(message, [{ qrImageData: uri }]);
    } catch {
      setNotice("Couldn’t share or copy. Try another option.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <View
        collapsable={false}
        ref={ref}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{
          backgroundColor: "white",
          padding: 16,
          borderTopWidth: 4,
          borderColor: "#00acc1",
          gap: 8,
        }}
      >
        <Text style={{ fontWeight: "700", color: "#007e8e", fontSize: 18 }}>
          Clover / Payment request
        </Text>
        {model.lines.map((line, i) => (
          <Text
            key={i}
            style={{
              color: "#202936",
              fontSize: 14,
              fontWeight:
                !i || line.startsWith("Payment options for") ? "700" : "400",
            }}
          >
            {line}
          </Text>
        ))}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "center",
          }}
        >
          {model.codes.map(({ uri, label }, i) => (
            <View
              key={i}
              style={{
                width: model.codes.length === 1 ? "76%" : "50%",
                padding: 6,
              }}
            >
              <Image
                source={{ uri }}
                resizeMode="contain"
                fadeDuration={0}
                accessibilityLabel={label}
                style={{ width: "100%", aspectRatio: 1 }}
                onLoad={() => setLoaded((old) => ({ ...old, [i]: uri }))}
                onError={() =>
                  setNotice(
                    "Couldn’t load a QR code. Check your payment options.",
                  )
                }
              />
              <Text
                style={{
                  fontWeight: "600",
                  fontSize: 12,
                  textAlign: "center",
                  color: "#202936",
                }}
              >
                {label}
              </Text>
            </View>
          ))}
        </View>
      </View>
      <Body>
        Choose Share payment card for Messenger. The image includes the payment
        details without a Clover link.
      </Body>
      <Button
        title="Share request"
        disabled={busy || !ready}
        onPress={() => void send("share")}
      />
      <PlanAction
        title="Copy request"
        disabled={busy}
        onPress={() => void send("text")}
      />
      <PlanAction
        title="Copy payment card"
        disabled={busy || !ready}
        onPress={() => void send("image")}
      />
      <PlanAction
        title="Share payment card"
        disabled={busy || !ready}
        onPress={() => void send("card")}
      />
      {!!notice && <Body>{notice}</Body>}
    </>
  );
}
