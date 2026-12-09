// Browser editor integration. Receipt preview, auth-adjacent controls and HTTP are isolated. No external requests.
const assert = require("node:assert/strict"),
  es = require("esbuild"),
  pw = require(
    require.resolve("playwright", {
      paths: [require("path").resolve(__dirname, "../../qa")],
    }),
  );
const prompt = require("./conversational-split-example.json").join("\n");
(async () => {
  const out = await es.build({
    stdin: {
      contents: `import {createRoot} from "react-dom/client";import {SplitBillEntry} from "./components/split-bill-entry";createRoot(document.body).render(<SplitBillEntry currentUserName="Daryl" context={window.ctx} startSplit={window.start} onClose={()=>{}} onSaved={()=>{}}/>);`,
      resolveDir: require("path").resolve(__dirname, ".."),
      loader: "tsx",
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    outdir: "/tmp/cv",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: "stubs",
        setup(b) {
          b.onResolve(
            {
              filter:
                /^(next\/(dynamic|navigation)|\.\/(adviser-chat|contextual-upgrade|finverse-connect-button|import-files-modal|recent-import-history|ai-consent)|@\/lib\/(preview-receipt-client|workspace-selection))$/,
            },
            (a) => ({ path: a.path, namespace: "stub" }),
          );
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `export default ()=>()=>null;export const AdviserChat=()=>null,useRouter=()=>({}),ResourceUpgradeNotice=()=>null,FinverseConnectButton=()=>null,ImportFilesModal=()=>null,RecentImportHistory=()=>null,requestAiConsent=async()=>true,readSelectedWorkspaceId=()=>"qa",previewReceiptFile=async file=>{window.uploads++;return Response.json({receiptStorageKey:"split-bill-receipts/test.jpg",preview:window.receipt})}`,
          }));
        },
      },
    ],
  });
  const browser = await pw.chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    for (const scope of ["ask", "main", "group", "circle"]) {
      const p = await browser.newPage({
        viewport: { width: scope === "main" ? 1280 : 390, height: 844 },
      });
      p.setDefaultTimeout(3000);
      const errors = [],
        saved = [];
      p.on("pageerror", (e) => errors.push(String(e)));
      await p.route("**/*", (r) => {
        const req = r.request();
        if (req.url().endsWith("/api/split-bills")) {
          saved.push(req.postDataJSON());
          return r.fulfill({ json: { bill: { id: "saved" } } });
        }
        return r.fulfill(
          req.resourceType() === "document"
            ? { contentType: "text/html", body: "<!doctype html><body></body>" }
            : { json: {} },
        );
      });
      await p.goto("http://localhost/test");
      await p.evaluate(
        ({ scope, prompt }) => {
          window.uploads = 0;
          window.receipt = {
            merchantName: "Lunch",
            billDate: "2026-11-19",
            currency: "PHP",
            total: "3148.35",
            discount: "220.35",
            serviceCharge: "300",
            confidence: 99,
            receiptText: "Discount 220.35",
            items: [
              { description: "Pad Thai", quantity: 3, amount: "1200" },
              { description: "Thai Milk Tea", amount: "360" },
              { description: "Rice", amount: "315" },
              { description: "Shared food", amount: "1193.70" },
            ],
          };
          if (scope === "ask")
            window.start = {
              instructions: prompt,
              workspaceId: "qa",
              file: new File(["test"], "test.jpg", { type: "image/jpeg" }),
            };
          if (["group", "circle"].includes(scope))
            window.ctx = {
              group: {
                id: "group",
                name: "Friends",
                members: ["George", "Nico", "Jeannie", "Anton"].map((name) => ({
                  name,
                })),
              },
              circleId: scope === "circle" ? "circle" : undefined,
            };
        },
        { scope, prompt },
      );
      try {
        await p.addScriptTag({
          content: out.outputFiles.find((f) => f.path.endsWith(".js")).text,
        });
        if (scope !== "ask") {
          await p.getByText("Split with Clover", { exact: true }).click();
          await p
            .locator("input[type=file]")
            .first()
            .setInputFiles({
              name: "test.jpg",
              mimeType: "image/jpeg",
              buffer: Buffer.from("test"),
            });
          await p.getByLabel(/How should we split/).fill(prompt);
        }
        await p.getByText("Apply split", { exact: true }).click();
        await p.getByText(/Split applied/).waitFor();
        assert.equal(saved.length, 0);
        assert.equal(await p.evaluate(() => window.uploads), 1);
        await p
          .getByRole("checkbox", { name: /Thai Milk Tea for George/ })
          .uncheck();
        await p.getByText("Save Bill", { exact: true }).click();
        await p.waitForURL("**/split-bill?bill=saved");
        assert.equal(saved.length, 1);
        assert.equal(saved[0].items.length, 6);
        assert.equal(
          saved[0].items.find((i) => i.description === "Thai Milk Tea")
            .participantIds.length,
          1,
        );
        assert.equal(saved[0].guidedSplit, true);
        assert.deepEqual(errors, []);
        console.log("PASS browser", scope);
      } catch (e) {
        console.log(
          errors,
          (await p.locator("body").innerText()).slice(0, 650),
        );
        throw e;
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
