// Local only. No accounts, payment networks, clipboard writes or actual sharing.
import { chromium, webkit } from "playwright";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const web = createRequire(new URL("../web/package.json", import.meta.url));
const qr = web("qrcode"),
  sharp = web("sharp"),
  decode = web("jsqr");
const bundle = web("esbuild").buildSync({
  stdin: {
    contents: `
import {createRoot} from 'react-dom/client';
import {PaymentCardActions} from './components/payment-card-actions';
import {groupPaymentMessage} from '../shared/group-payment-request';
const root=createRoot(document.querySelector('main'));
window.show=methods=>{
 const message=groupPaymentMessage({owner:"Tim",group:"BGC",groupPath:"/split-bill/request/private-token",people:[],plan:{owner:"Tim",transfers:[{from:"Pabs",to:"Tim",cents:153338,currency:"PHP"},{from:"Pabs",to:"Bobby",cents:22216,currency:"PHP"}]},paymentOptions:methods},"https://clover.test",(a,c)=>c+" "+a.toFixed(2));
 root.render(<PaymentCardActions methods={methods} message={message}/>);
};`,
    loader: "tsx",
    resolveDir: fileURLToPath(new URL("../web/", import.meta.url)),
  },
  jsx: "automatic",
  bundle: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
const methods = await Promise.all(
  ["BPI", "GCash", "Maya"].map(async (provider, i) => ({
    provider,
    label: provider,
    accountName: "Tim",
    accountNumber: "001234" + i,
    currency: "PHP",
    qrImageData: await qr.toDataURL(
      "SAMPLE ONLY " + provider + "0".repeat(160),
      { width: 480, margin: 4 },
    ),
  })),
);
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.setContent("<main></main>");
    await page.evaluate(() => {
      window.drawn = [];
      const orig = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (...args) {
        window.drawn.push(args[0]);
        return orig.apply(this, args);
      };
      window.ClipboardItem = class {
        constructor(data) {
          this.data = data;
        }
      };
      Object.defineProperties(navigator, {
        clipboard: {
          value: {
            writeText: async (s) => (window.copy = s),
            write: async (items) => (window.img = items[0].data["image/png"]),
          },
        },
        canShare: { value: (data) => data.files.length === 1 },
        share: {
          value: async (data) => {
            window.share = data;
          },
        },
      });
    });
    await page.addScriptTag({ content: bundle });
    const click = (name) =>
      page.getByRole("button", { name, exact: true }).click({ timeout: 5000 });
    for (const count of [3, 1, 0]) {
      await page.evaluate(
        (ms) => {
          window.drawn = [];
          window.show(ms);
        },
        methods.slice(0, count),
      );
      await click("Copy request");
      await click("Copy payment card");
      await click("Share request");
      const out = await page.evaluate(async () => {
        const file = window.share.files[0];
        const url = await new Promise((res) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.readAsDataURL(file);
        });
        return {
          same: file === window.img,
          text: window.share.text,
          copy: window.copy,
          drawn: window.drawn.join(" "),
          url,
        };
      });
      assert(out.same);
      assert.equal(out.text, out.copy);
      assert.match(out.copy, /private-token/);
      assert.doesNotMatch(out.drawn, /private-token|https?:|data:image/);
      assert.match(out.drawn, /Pabs → Bobby · PHP 222.16/);
      await click("Share payment card");
      assert(
        await page.evaluate(
          () => !window.share.text && window.share.files[0] === window.img,
        ),
      );
      const bytes = Buffer.from(out.url.split(",")[1], "base64");
      const { height } = await sharp(bytes).metadata();
      for (let i = 0; i < count; i++) {
        assert(out.drawn.includes(methods[i].accountNumber));
        const top =
          height - 62 - 560 * (Math.ceil(count / 2) - Math.floor(i / 2));
        const { data, info } = await sharp(bytes)
          .extract({
            left: count === 1 ? 306 : 56 + 500 * (i % 2),
            top,
            width: 468,
            height: 480,
          })
          .resize(310)
          .jpeg({ quality: 72 })
          .toBuffer()
          .then((b) =>
            sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
          );
        assert.equal(
          decode(new Uint8ClampedArray(data), info.width, info.height)?.data,
          "SAMPLE ONLY " + methods[i].provider + "0".repeat(160),
        );
      }
      if (count < 3) assert.doesNotMatch(out.drawn, /Maya/);
      console.log(
        engine.name(),
        count,
        "codes, copy, share and compressed QR decoding passed",
      );
    }
    await page.evaluate(
      (ms) => window.show(ms),
      [methods[0], { ...methods[1], qrImageData: "invalid" }],
    );
    await page.getByRole("alert").waitFor({ timeout: 3000 });
    assert(
      await page
        .getByRole("button", { name: "Copy payment card" })
        .isDisabled(),
    );
  } finally {
    await browser.close();
  }
}
