import { PublicPaymentRequest } from "@/components/public-payment-request";

// Only the grouped request screen supplies the optional bundled prop.
const PaymentRequestPage: (props: {
  params: Promise<{ token: string }>;
}) => ReturnType<typeof PublicPaymentRequest> = PublicPaymentRequest;

export default PaymentRequestPage;
