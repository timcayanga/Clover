"use client";
import { sharePaymentMessage } from "../lib/share-payment-message";
import { useState, useEffect } from "react";
import type { CardMethod } from "../../shared/payment-card";
import { renderPaymentCard } from "../lib/payment-card";

export function PaymentCardActions({
  message,
  methods,
}: {
  message: string;
  methods: CardMethod[];
}) {
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<{
    message: string;
    methods: CardMethod[];
    file?: File;
    url?: string;
  }>();
  useEffect(() => {
    let active = true,
      url = "";
    setNotice("");
    renderPaymentCard(message, methods)
      .then((file) => {
        if (!active) return;
        url = URL.createObjectURL(file);
        setResult({ message, methods, file, url });
      })
      .catch(() => {
        if (active) setResult({ message, methods });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [message, methods]);
  const current =
    result?.message === message && result.methods === methods
      ? result
      : undefined;
  const file = current?.file;
  async function act(mode: "copy" | "image" | "share" | "card") {
    setNotice("");
    try {
      if (mode === "copy") {
        await navigator.clipboard.writeText(message);
        setNotice(
          "Request copied. Use Copy payment card to paste the QR codes.",
        );
        return;
      }
      if (!file) return;
      if (mode === "image") {
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": file }),
        ]);
        setNotice("Payment card copied. Paste it into Messenger.");
        return;
      }
      if (!navigator.canShare?.({ files: [file] })) {
        setNotice(
          "This browser can’t share images directly. Copy or save the card and attach it in Messenger.",
        );
        return;
      }
      await sharePaymentMessage(file, mode === "share" ? message : undefined);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setNotice(
        mode === "copy"
          ? "Select and copy the request text."
          : "Save the payment card and attach the image in your chat.",
      );
    }
  }
  return (
    <>
      <p>
        Choose Share payment card for Messenger. The image includes the payment
        details without a Clover link.
      </p>
      <button
        type="button"
        className="button button-primary"
        disabled={!file}
        onClick={() => void act("share")}
      >
        Share request
      </button>
      <button
        type="button"
        className="button button-secondary"
        onClick={() => void act("copy")}
      >
        Copy request
      </button>
      <button
        type="button"
        className="button button-secondary"
        disabled={!file}
        onClick={() => void act("image")}
      >
        Copy payment card
      </button>
      {file && (
        <>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => void act("card")}
          >
            Share payment card
          </button>
          <a
            className="button button-secondary"
            download={file.name}
            href={current?.url}
          >
            Save payment card
          </a>
          <details>
            <summary>Preview payment card</summary>
            <img
              style={{ width: "100%", height: "auto" }}
              alt="Payment request and selected payment methods"
              src={current?.url}
            />
          </details>
        </>
      )}
      {current && !file && (
        <p role="alert">
          Couldn’t create the complete card. Check the selected QR images or try
          a smaller request.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
