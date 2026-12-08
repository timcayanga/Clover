import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mobileApiResponse } from "../lib/mobile-api-response";
import {
  mobileSplitBillInput,
  mobileSplitBillPayload,
} from "../lib/mobile-together-input";

// Exercise the actual app queue under tsx without pulling React Native type
// declarations into the server project. Only storage and transport are fakes.
export async function checkMobileReceiptContract() {
  await checkScanDate("2026-11-19", "2026-11-19");
  await checkScanDate("2037-03-18", "2026-12-06");
}

async function checkScanDate(billDate: string, expected: string) {
  const { SplitReceiptQueue } = createRequire(import.meta.url)(
    "../../mobile/src/offline/split-receipts.ts",
  );
  const storage = new Map<string, unknown>();
  let saved: unknown;
  const queue = new SplitReceiptQueue(
    {
      get: async (k: string) => storage.get(k),
      set: async (k: string, v: unknown) => storage.set(k, structuredClone(v)),
      remove: async (k: string) => storage.delete(k),
      keys: async (prefix: string) =>
        [...storage.keys()].filter((k) => k.startsWith(prefix)),
    },
    {
      access: async () => {},
      changed: () => {},
      read: async () => ({ evidence: null }),
      upload: async () =>
        JSON.parse(
          JSON.stringify(
            mobileApiResponse("split-receipt-preview", {
              attemptId: "8319927a-626c-4e49-b802-f1427e5e1531",
              receiptStorageKey: "split-bill-receipts/test",
              preview: {
                merchantName: "Cafe",
                billDate,
                currency: "PHP",
                total: "88.00",
                tax: "8.00",
                discount: "20.00",
                discountParts: ["5.00", "15.00"],
                items: [{ description: "Coffee", amount: "100.00", quantity: 2, unitPrice: "50.00" }],
                confidence: 80,
                receiptText: "Coffee 100\n" + billDate.split("-").slice(1).concat(billDate.slice(0, 4)).join("/"),
              },
            }),
          ),
        ),
      save: async (_: unknown, body: unknown) => {
        saved = JSON.parse(JSON.stringify(body));
        return { id: "saved", items: [] };
      },
      saved: () => {},
    },
  );
  try {
    queue.connect(true);
    await queue.add(
      {
        file: {
          id: "scan",
          workspaceId: "qa",
          name: "receipt.jpg",
          size: 4,
          mimeType: "image/jpeg",
        },
        date: "2026-12-06",
        currency: "PHP",
        participants: [{ name: "Alex" }],
      },
      async () => "data",
    );
    await new Promise((resolve) => setImmediate(resolve));
    const parsed = mobileSplitBillInput.parse(saved);
    assert.equal(parsed.billDate, expected);
    assert.equal(parsed.receipt?.items[0].quantity, 2);
    assert.equal(parsed.receipt?.items[0].unitPrice, "50.00");
    for (const quantity of [null, 3, "unknown"]) {
      const legacy = mobileSplitBillInput.parse({
        ...parsed, receipt: { ...parsed.receipt, items: [{ ...parsed.receipt!.items[0], quantity }] },
      });
      assert.deepEqual(legacy.receipt?.items, [{ description: "Coffee", amount: "100.00" }]);
    }
    const payload = mobileSplitBillPayload(parsed);
    assert.deepEqual(
      payload.items.map((i) => [i.description, i.amount]),
      [
        ["Coffee", "100.00"],
        ["Tax", "8.00"],
        ["Discount", "-5.00"],
        ["Discount", "-15.00"],
      ],
    );
    assert.equal(parsed.receipt?.needsReview, true);
  } finally {
    await queue.close();
  }
}
