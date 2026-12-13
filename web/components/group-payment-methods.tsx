import { paymentOptionLabel } from "../../shared/payment-request-amount";
import type { GroupPaymentOption } from "../../shared/group-payment-request";

export function GroupPaymentMethodMark({ option }: { option: Pick<GroupPaymentOption, "provider" | "label" | "brandLogoUrl"> }) {
  return <>
    <img className="group-payment-mark" src={option.brandLogoUrl ?? "/assets/account-types/bank.png"} alt="" width={36} height={36} />
    <strong>{paymentOptionLabel(option.provider, option.label)}</strong>
  </>;
}

export function GroupPaymentMethods({ options }: { options: GroupPaymentOption[] }) {
  if (!options.length) return null;
  return <section className="group-payment-methods" aria-label="Payment options">
    <h3>Payment options</h3>
    {options.map((option) => (
      <div className="group-payment-method" key={option.id}>
        <div className="group-payment-method__details">
          <div className="group-payment-identity">
            <GroupPaymentMethodMark option={option} />
            <span>{option.currency}</span>
          </div>
          {option.accountName && <div>{option.accountName}</div>}
          {option.accountNumber && <div>Account number <strong>{option.accountNumber}</strong></div>}
          {option.routingCode && <div>Routing code <strong>{option.routingCode}</strong></div>}
          {!option.qrImageData && option.qrPayload && <code>{option.qrPayload}</code>}
        </div>
        {option.qrImageData && <img className="group-payment-qr" src={option.qrImageData} alt={`Payment QR for ${option.label}`} width={136} height={136} />}
      </div>
    ))}
  </section>;
}
