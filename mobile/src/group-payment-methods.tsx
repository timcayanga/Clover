import { Image, View } from "react-native";
import type { GroupPaymentOption } from "../../shared/group-payment-request";
import { PaymentOptionMark } from "./payment-option-mark";
import { Body, Card } from "./ui";

export function GroupPaymentMethods({ options }: { options: GroupPaymentOption[] }) {
  if (!options.length) return null;
  return <View style={{ gap: 10 }}>
    <Body muted={false}>Payment options</Body>
    {options.map((option) => <Card key={option.id}>
      <PaymentOptionMark provider={option.provider} label={option.label} identity={option} />
      <Body>{option.currency}</Body>
      {option.accountName && <Body>{option.accountName}</Body>}
      {option.accountNumber && <Body>Account number {option.accountNumber}</Body>}
      {option.routingCode && <Body>Routing code {option.routingCode}</Body>}
      {!option.qrImageData && option.qrPayload && <Body>{option.qrPayload}</Body>}
      {option.qrImageData && <Image
        source={{ uri: option.qrImageData }}
        accessibilityLabel={`Payment QR for ${option.label}`}
        style={{ width: 144, height: 144, borderRadius: 8, alignSelf: "center", backgroundColor: "white" }}
        resizeMode="contain"
      />}
    </Card>)}
  </View>;
}
