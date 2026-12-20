// Some destinations discard captions. The file itself contains the full payment instructions.
export function sharePaymentMessage(file: File, text?: string) {
  const payload = { files: [file] };
  if (!navigator.canShare?.(payload)) throw Error("Image sharing unavailable");
  return navigator.share(
    text && navigator.canShare({ ...payload, text })
      ? { ...payload, text }
      : payload,
  );
}
