export function sharePaymentMessage(
  title: string,
  text: string,
  images: string[] = [],
) {
  let files: File[] = [];
  try {
    files = images.flatMap((uri, i) => {
      const match =
        /^data:(image\/(png|jpeg|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(uri);
      if (!match) return [];
      const bytes = Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0));
      return [
        new File([bytes], `payment-${i + 1}.${match[2]}`, { type: match[1] }),
      ];
    });
    if (files.length && navigator.canShare?.({ title, text, files }))
      return navigator.share({ title, text, files });
  } catch {
    /* Some browsers support only text. */
  }
  return navigator.share({ title, text });
}
