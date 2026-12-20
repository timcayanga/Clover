import { uploadSessionsPerDay } from "@/lib/qa-upload-policy";
import { capturePostHogServerEvent } from "./analytics-server";
import { normalizeReceiptCaptureLocation } from "../../shared/receipt-capture-location";
import { measureImportTiming } from "./import-timing";
import { NativeInputError } from "./native-input-error";
import { createHash } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { CopyObjectCommand, GetObjectCommand, DeleteObjectCommand, CreateMultipartUploadCommand,
  UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { prisma } from "./prisma";
import { getEnv } from "./env";
import { getR2Client, getReceiptPartSigner, uploadObject, getLocalImportObjectPath } from "./s3";
import {
  validateImportFileMetadata,
  validateImportFileBytes,
} from "./import-file-validation";
import { withCompletedNativeUpload } from "./native-upload-validation";
import { withMobileRequestContext } from "./mobile-request-context";
import { normalizeDeviceTextEvidence } from "../../shared/device-text-evidence";
import {
  NATIVE_UPLOAD_MAX_SIZE,
  RECEIPT_PARTS_PER_REQUEST,
  NATIVE_UPLOAD_PART_SIZE,
  nativeUploadPartBytes,
  transferUploadParts,
  nativeUploadRejection,
  uploadSizeProblem,
  isUploadPhoto,
  isUploadPdf,
} from "../../shared/native-upload";

type Upload = {
  response: Record<string, unknown> | null;
  id: string;
  // Transport ownership uses the authenticated Clerk ID, not User.id.
  userId: string;
  workspaceId: string;
  fileName: string;
  contentType: string;
  size: number;
  parts: Record<string, string>;
  state: string;
  leaseUntil: Date | null;
  expiresAt: Date;
};
const key = (id: string, index: number) => `native-upload-parts/${id}/${index}`;
const publicState = (row: Upload) => ({
  parts: Object.keys(row.parts).map(Number),
  partSize: NATIVE_UPLOAD_PART_SIZE,
  binaryParts: true,
  binaryPartsPerRequest: RECEIPT_PARTS_PER_REQUEST,
  state: row.state,
  size: row.size,
  ...(row.state === "finalizing" ? { activeFinalization: Boolean(row.leaseUntil && row.leaseUntil > new Date()) } : {}),
  ...(row.state === "done" ? {
    canonicalImportFileId: typeof row.response?.canonicalImportFileId === "string" ? row.response.canonicalImportFileId : row.id,
  } : {}),
});
const getPart = async (id: string, index: number) => {
  if (process.env.NODE_ENV !== "production")
    return readFile(getLocalImportObjectPath(key(id, index)));
  const result = await getR2Client().send(
    new GetObjectCommand({
      Bucket: getEnv().R2_BUCKET_NAME,
      Key: key(id, index),
    }),
  );
  if (!result.Body)
    throw new NativeInputError(
      "Upload part is unavailable. Resume the upload.",
    );
  return Buffer.from(await result.Body.transformToByteArray());
};
// A signed part can write only this upload's temporary object and exact byte
// count. Completing or aborting the multipart upload revokes the write URL.
const receiptObject = (id: string) => ({Bucket:getEnv().R2_BUCKET_NAME, Key:key(id,0)});
async function abortReceiptPart(id: string, upload: string) {
  await getR2Client().send(new AbortMultipartUploadCommand({...receiptObject(id),UploadId:upload}))
    .catch(error => {if (error.name !== "NoSuchUpload") throw error;});
}
async function directReceiptTransfer(row: Upload) {
  const sign = async (upload: string) => ({
    url: await getSignedUrl(
      getReceiptPartSigner(),
      new UploadPartCommand({
        ...receiptObject(row.id),
        UploadId: upload,
        PartNumber: 1,
        ContentLength: row.size,
      }),
      { expiresIn: 120, signableHeaders: new Set(["content-length"]) },
    ),
  });
  if (row.state !== "uploading" || Object.keys(row.parts).length) return;
  if (typeof row.response?.receiptMultipart === "string")
    return sign(row.response.receiptMultipart);

  // Never hold the database lock while contacting storage. Atomically choose
  // one transfer, even if a start response was lost or chunk upload already won.
  const created = (
    await getR2Client().send(
      new CreateMultipartUploadCommand({
        ...receiptObject(row.id),
        ContentType: row.contentType,
      }),
    )
  ).UploadId;
  if (!created) return;
  let attached = false;
  try {
    const signed = await sign(created);
    const changed = await prisma.$executeRaw`UPDATE "NativeUploadSession"
      SET "response"=${JSON.stringify({ receiptMultipart: created })}::jsonb
      WHERE "id"=${row.id} AND "userId"=${row.userId} AND "workspaceId"=${row.workspaceId}
        AND "state"='uploading' AND "expiresAt">CURRENT_TIMESTAMP
        AND "parts"='{}'::jsonb AND ("response"->>'receiptMultipart') IS NULL`;
    if (changed === 1) {
      attached = true;
      return signed;
    }
    const current = await owned(row.id, row.userId, row.workspaceId);
    if (
      current.state === "uploading" &&
      typeof current.response?.receiptMultipart === "string"
    )
      return sign(current.response.receiptMultipart);
  } finally {
    if (!attached) await abortReceiptPart(row.id, created).catch(() => {});
  }
}

async function readDirectReceipt(
  id: string,
  userId: string,
  workspaceId: string,
  etag: string,
  prepare?: (name: string, type: string) => void,
) {
  if (!/^"[a-f0-9]{32}"$/i.test(etag))
    throw new NativeInputError("Invalid receipt upload acknowledgement.");
  const row = await prisma.$transaction(
    async (tx) => {
      const [locked] = await tx.$queryRaw<
        Upload[]
      >`SELECT * FROM "NativeUploadSession" WHERE "id"=${id}
      AND "userId"=${userId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
      const upload = locked?.response?.receiptMultipart;
      if (
        !locked ||
        locked.state !== "uploading" ||
        locked.expiresAt <= new Date() ||
        typeof upload !== "string"
      )
        throw new NativeInputError("Choose the receipt again.");
      prepare?.(locked.fileName, locked.contentType);
      try {
        await getR2Client().send(
          new CompleteMultipartUploadCommand({
            ...receiptObject(id),
            UploadId: upload,
            MultipartUpload: { Parts: [{ ETag: etag, PartNumber: 1 }] },
          }),
        );
      } catch (error) {
        // A previous completion can commit at storage before the response arrives.
        // Only an existing object for this owned upload can recover that result.
        if ((error as Error).name !== "NoSuchUpload") throw error;
      }
      return locked;
    },
    { timeout: 15000 },
  );
  const source = receiptObject(row.id);
  const object = await getR2Client().send(new GetObjectCommand(source));
  if (!object.Body)
    throw new NativeInputError(
      "Upload part is unavailable. Resume the upload.",
    );
  const bytes = Buffer.from(await object.Body.transformToByteArray());
  if (
    bytes.length !== row.size ||
    etag.toLowerCase() !==
      '"' + createHash("md5").update(bytes).digest("hex") + '"'
  )
    throw new NativeInputError(
      "Upload verification failed. Choose the original file again.",
    );
  // Bind the copy to the exact object we verified. If it expired or changed,
  // persist the verified bytes instead. Never trust a client-supplied source key.
  const persistOriginal = async (destination: string) => {
    if (object.ETag) {
      try {
        const copy = await getR2Client().send(
          new CopyObjectCommand({
            Bucket: source.Bucket,
            Key: destination,
            CopySource: source.Bucket + "/" + source.Key,
            CopySourceIfMatch: object.ETag,
            MetadataDirective: "REPLACE",
            ContentType: row.contentType || "application/octet-stream",
          }),
        );
        if (copy.CopyObjectResult?.ETag) return;
      } catch {
        /* The temporary part may already have been cleaned up. */
      }
    }
    await uploadObject(
      destination,
      bytes,
      row.contentType || "application/octet-stream",
    );
  };
  return {
    name: row.fileName,
    type: row.contentType,
    size: bytes.length,
    sourceBytes: bytes,
    persistOriginal,
  };
}
async function cleanup(row: Upload) {
  if (typeof row.response?.receiptMultipart === "string") await abortReceiptPart(row.id,row.response.receiptMultipart);
  // Delete every possible part, including any object written before a lost DB acknowledgement.
  for (let i = 0; i < Math.ceil(row.size / NATIVE_UPLOAD_PART_SIZE); i++) {
    if (process.env.NODE_ENV !== "production")
      await unlink(getLocalImportObjectPath(key(row.id, i))).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    else
      await getR2Client().send(
        new DeleteObjectCommand({
          Bucket: getEnv().R2_BUCKET_NAME,
          Key: key(row.id, i),
        }),
      );
  }
}
/** Cancel under each upload row lock, so no part can be written after cleanup.
 * A live finalizer must finish/expire first; the durable deletion tombstone keeps
 * the identity blocked and the deletion sweep retries rather than losing its files. */
export async function purgeNativeUploadsForUser(clerkUserId: string) {
  const rows = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`native-upload:${clerkUserId}`}))`;
    const rows = await tx.$queryRaw<Upload[]>`SELECT * FROM "NativeUploadSession" WHERE "userId"=${clerkUserId} FOR UPDATE`;
    if (rows.some(row => row.state === "finalizing" && row.leaseUntil && row.leaseUntil > new Date()))
      throw new Error("An upload is finishing. Account cleanup will retry automatically.");
    await tx.$executeRaw`UPDATE "NativeUploadSession" SET "state"='cancelled' WHERE "userId"=${clerkUserId}`;
    return rows;
  });
  for (const row of rows) {
    await cleanup(row);
    await prisma.$executeRaw`DELETE FROM "NativeUploadSession" WHERE "id"=${row.id} AND "userId"=${clerkUserId} AND "state"='cancelled'`;
  }
}
export async function cleanupExpiredNativeUploads() {
  const rows = await prisma.$queryRaw<
    Upload[]
  >`SELECT * FROM "NativeUploadSession" WHERE "expiresAt"<CURRENT_TIMESTAMP AND ("leaseUntil" IS NULL OR "leaseUntil"<CURRENT_TIMESTAMP) ORDER BY "expiresAt" LIMIT 5`;
  for (const row of rows) {
    const claimed =
      await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"='cancelled' WHERE "id"=${row.id} AND "expiresAt"<CURRENT_TIMESTAMP AND ("leaseUntil" IS NULL OR "leaseUntil"<CURRENT_TIMESTAMP)`;
    if (!claimed) continue;
    await cleanup(row);
    await prisma.$executeRaw`DELETE FROM "NativeUploadSession" WHERE "id"=${row.id} AND "expiresAt"<CURRENT_TIMESTAMP`;
  }
  return rows.length;
}
async function readUploadPart(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/octet-stream") {
    const rawIndex = new URL(request.url).searchParams.get("index");
    if (rawIndex === null || !/^(0|[1-9]\d{0,2})$/.test(rawIndex))
      throw new NativeInputError("Invalid upload part.");
    const limit = RECEIPT_PARTS_PER_REQUEST * NATIVE_UPLOAD_PART_SIZE;
    if (Number(request.headers.get("content-length")) > limit)
      throw new NativeInputError("Upload part is too large.");
    const bytes = Buffer.from(await request.arrayBuffer());
    if (!bytes.length || bytes.length > limit)
      throw new NativeInputError("Upload part size does not match the file.");
    return { index: Number(rawIndex), bytes, requestBodyBytes: bytes.length };
  }
  if (Number(request.headers.get("content-length")) > 2_200_000)
    throw new NativeInputError("Upload part is too large.");
  const raw = await request.text();
  if (raw.length > 2_200_000)
    throw new NativeInputError("Upload part is too large.");
  const body = z
    .object({
      index: z.number().int().nonnegative(),
      base64: z.string().max(2_097_152),
    })
    .strict()
    .parse(JSON.parse(raw));
  const bytes = Buffer.from(body.base64, "base64");
  // Re-encoding verifies the alphabet, padding and unused trailing bits in one check.
  if (bytes.toString("base64") !== body.base64)
    throw new NativeInputError("Upload part size does not match the file.");
  return { index: body.index, bytes, requestBodyBytes: Buffer.byteLength(raw) };
}

async function owned(id: string, userId: string, workspaceId: string) {
  const [row] = await prisma.$queryRaw<
    Upload[]
  >`SELECT * FROM "NativeUploadSession" WHERE "id"=${id} AND "userId"=${userId} AND "workspaceId"=${workspaceId}`;
  if (!row || row.expiresAt <= new Date())
    throw new NativeInputError(
      "This upload session expired. Choose the file again.",
    );
  return row;
}
async function assembleUpload(row: Upload, concurrency = 4) {
  const count = Math.ceil(row.size / NATIVE_UPLOAD_PART_SIZE);
  const assembled = Buffer.allocUnsafe(row.size);
  // Bound R2 concurrency while preserving exact byte order and per-part validation.
  await transferUploadParts(count, concurrency, async index => {
    const digest = row.parts[String(index)];
    if (!digest) throw new NativeInputError("Some upload parts are missing. Resume the upload.");
    const part = await getPart(row.id, index);
    if (part.length !== nativeUploadPartBytes(row.size, index) ||
        createHash("sha256").update(part).digest("hex") !== digest) {
      throw new NativeInputError("Upload verification failed. Choose the original file again.");
    }
    assembled.set(part, index * NATIVE_UPLOAD_PART_SIZE);
  });
  return assembled;
}

export async function readReceiptUpload(id: string, userId: string, workspaceId: string,
  beforeAssemble?: (name: string, type: string) => void, directETag?: string | null) {
  z.string().uuid().parse(id);
  if(directETag)return readDirectReceipt(id,userId,workspaceId,directETag,beforeAssemble);
  const row = await owned(id, userId, workspaceId);
  if (row.state !== "uploading") throw new NativeInputError("Choose the receipt again.");
  beforeAssemble?.(row.fileName, row.contentType);
  // Fetch the parts of a typical full-resolution phone JPEG in one R2 round trip.
  const bytes = await assembleUpload(row, 6);
  // A multipart receipt is already assembled and verified. Pass those exact
  // bytes to the reader without cloning the whole upload through a File.
  return { name: row.fileName, type: row.contentType, size: bytes.byteLength, sourceBytes: bytes, persistOriginal:undefined };
}

type ImportProcessor = (request: Request, id: string) => Promise<Response>;
const processImport: ImportProcessor = async (request, id) =>
  (await import("@/app/api/imports/[importId]/process/route")).POST(request, {
    params: Promise.resolve({ importId: id }),
  });
export async function nativeUploadRequest(
  request: Request,
  id: string,
  userId: string,
  workspaceId: string,
  action: string,
  processor: ImportProcessor = processImport,
  receipt?: { prepare?: (name: string, type: string) => void },
) {
  z.string().uuid().parse(id);
  if (action === "start") {
    const input = z
      .object({
        name: z.string().trim().min(1).max(255),
        mimeType: z.string().max(150),
        size: z.number().int().positive().max(NATIVE_UPLOAD_MAX_SIZE),
      })
      .strict()
      .parse(await request.json());
    const sizeProblem = uploadSizeProblem(input.name, input.mimeType, input.size);
    if (sizeProblem) throw new NativeInputError(sizeProblem);
    const problem = validateImportFileMetadata({
      fileName: input.name,
      contentType: input.mimeType,
    });
    if (problem) throw new NativeInputError(problem);
    const row = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`native-upload:${userId}`}))`;
      // The mobile API passes the verified Clerk subject; User.id is a different ID.
      const [existing] = await tx.$queryRaw<
        ((Upload | { id: null }) & { ownerExists: boolean; deleting: boolean; daily: bigint; active: bigint; importExists: boolean })[]
      >`SELECT session.*, identity.*, limits.*
        FROM (SELECT EXISTS(SELECT 1 FROM "User" WHERE "clerkUserId"=${userId}) AS "ownerExists",
                     EXISTS(SELECT 1 FROM "ClerkIdentityDeletion" WHERE "clerkUserId"=${userId}) AS deleting) identity
        LEFT JOIN "NativeUploadSession" session ON session."id"=${id}
        LEFT JOIN LATERAL (
          SELECT EXISTS(SELECT 1 FROM "ImportFile" WHERE "id"=${id}) AS "importExists",
                 COUNT(*) FILTER (WHERE "createdAt">CURRENT_TIMESTAMP-INTERVAL '24 hours') AS daily,
                 COUNT(*) FILTER (WHERE "state" NOT IN ('done','cancelled') AND "expiresAt">CURRENT_TIMESTAMP) AS active
          FROM "NativeUploadSession" WHERE "userId"=${userId} AND session."id" IS NULL
            AND ("createdAt">CURRENT_TIMESTAMP-INTERVAL '24 hours' OR ("state" NOT IN ('done','cancelled') AND "expiresAt">CURRENT_TIMESTAMP))
        ) limits ON true`;
      if (!existing.ownerExists) throw new NativeInputError("Your account is unavailable. Please sign in again.");
      if (existing.deleting) throw new NativeInputError("This account is being deleted.");
      if (existing.id !== null) {
        if (
          existing.userId !== userId ||
          existing.workspaceId !== workspaceId ||
          existing.fileName !== input.name ||
          existing.size !== input.size ||
          existing.contentType !== input.mimeType
        )
          throw new NativeInputError("Upload ID belongs to another file.");
        return existing;
      }
      if (existing.importExists)
        throw new NativeInputError(
          "This import ID is already in use. Choose the file again.",
        );
      if (Number(existing.daily) >= uploadSessionsPerDay(userId))
        throw new NativeInputError(
          "Too many upload sessions today. Please try again tomorrow.",
        );
      if (Number(existing.active) >= 10)
        throw new NativeInputError(
          "Finish or cancel a pending upload before adding another.",
        );
      const [created] = await tx.$queryRaw<
        Upload[]
      >`INSERT INTO "NativeUploadSession" ("id","userId","workspaceId","fileName","contentType","size","expiresAt") VALUES (${id},${userId},${workspaceId},${input.name},${input.mimeType},${input.size},CURRENT_TIMESTAMP + INTERVAL '24 hours') RETURNING *`;
      return created;
    });
    if (row.expiresAt <= new Date() || row.state === "cancelled")
      throw new NativeInputError(
        "This upload expired or was cancelled. Choose the file again.",
      );
    if (row.state === "uploading") receipt?.prepare?.(row.fileName, row.contentType);
    if (receipt && process.env.NODE_ENV === "production" && new URL(request.url).searchParams.get("originalTransfer") === "1" &&
        isUploadPhoto(row.fileName,row.contentType) && row.size <= 10 * 1024 * 1024 && row.size >= 1024 * 1024) {
      return Response.json({...publicState(row),originalTransfer:await directReceiptTransfer(row).catch(() => undefined)});
    }
    return Response.json(publicState(row));
  }
  if (action === "cancel") {
    const [existing] = await prisma.$queryRaw<
      Upload[]
    >`SELECT * FROM "NativeUploadSession" WHERE "id"=${id}`;
    if (!existing) return Response.json({ ok: true });
  }
  if (action === "part") {
    const { index, bytes, requestBodyBytes } = await readUploadPart(request);
    const chunks = Array.from({ length: Math.max(1, Math.ceil(bytes.length / NATIVE_UPLOAD_PART_SIZE)) }, (_, n) => {
      const data = bytes.subarray(n * NATIVE_UPLOAD_PART_SIZE, (n + 1) * NATIVE_UPLOAD_PART_SIZE);
      return { index: index + n, data, digest: createHash("sha256").update(data).digest("hex") };
    });
    const duplicate = await prisma.$transaction(
      async (tx) => {
        const [current] = await tx.$queryRaw<
          Upload[]
        >`SELECT * FROM "NativeUploadSession" WHERE "id"=${id} AND "userId"=${userId} AND "workspaceId"=${workspaceId} FOR UPDATE`;
        if (!current || current.expiresAt <= new Date())
          throw new NativeInputError("This upload session expired. Choose the file again.");
        if (current.state !== "uploading" || current.response?.receiptMultipart)
          throw new NativeInputError(
            "This upload is no longer accepting parts.",
          );
        for (const chunk of chunks) {
          if (chunk.index >= Math.ceil(current.size / NATIVE_UPLOAD_PART_SIZE) ||
              chunk.data.length !== nativeUploadPartBytes(current.size, chunk.index))
            throw new NativeInputError("Upload part size does not match the file.");
          const saved = current.parts[String(chunk.index)];
          if (saved && saved !== chunk.digest)
            throw new NativeInputError("This part differs from the original upload.");
        }
        const pending = chunks.filter(chunk => !current.parts[String(chunk.index)]);
        if (!pending.length) return true;
        const parts = { ...current.parts };
        // Drain every write before acknowledging the batch or releasing the lock on failure.
        await transferUploadParts(pending.length, RECEIPT_PARTS_PER_REQUEST, async position => {
          const chunk = pending[position];
          await uploadObject(key(id, chunk.index), chunk.data, "application/octet-stream");
          parts[String(chunk.index)] = chunk.digest;
        });
        await tx.$executeRaw`UPDATE "NativeUploadSession" SET "parts"=${JSON.stringify(parts)}::jsonb WHERE "id"=${id}`;
        return false;
      },
      { timeout: 30000 },
    );
    // Server counts complete part bodies, including duplicates, independently
    // of whether the client received the acknowledgement.
    const attemptHeader = request.headers.get("x-clover-upload-attempt") ?? "";
    const attempt = /^\d{1,8}$/.test(attemptHeader) ? Number(attemptHeader) : 0;
    if (attempt > 1) console.info("[native-upload-retry-part]", JSON.stringify({
      importFileId: id, attempt, index, sourceBytes: bytes.length,
      requestBodyBytes, duplicate,
      reportedResend: request.headers.get("x-clover-upload-resend") === "1",
    }));
    return Response.json({ ok: true });
  }
  const row = await owned(id, userId, workspaceId);
  if (action === "cancel") {
    const changed =
      await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"='cancelled' WHERE "id"=${id} AND "state"='uploading'`;
    if (!changed && row.state !== "cancelled")
      throw new NativeInputError(
        "Clover has already received this file. Open the saved import to check its status.",
      );
    await cleanup(row);
    return Response.json({ ok: true });
  }
  if (action !== "complete")
    throw new NativeInputError("Unknown upload action.");
  if (Number(request.headers.get("content-length")) > 256_000)
    throw new NativeInputError("Upload details are too large.");
  const completionBody = await request.text();
  if (new TextEncoder().encode(completionBody).length > 256_000)
    throw new NativeInputError("Upload details are too large.");
  const { password, importMode, cameraPhoto, deviceText: suppliedDeviceText, receiptCaptureLocation: suppliedLocation } = z
    .object({ password: z.string().max(256).optional(), importMode: z.enum(["receipt", "statement", "portfolio", "account_detail"]).optional(), cameraPhoto: z.boolean().optional(), deviceText: z.unknown().optional(), receiptCaptureLocation: z.unknown().optional() })
    .strict()
    .parse(JSON.parse(completionBody));
  // The original is still validated below. OCR is bounded, untrusted evidence,
  // forwarded only with its photo; never accept client financial rows here.
  const deviceText = isUploadPhoto(row.fileName, row.contentType)
    ? normalizeDeviceTextEvidence(suppliedDeviceText) : null;
  const saved = await prisma.importFile.findFirst({
    where: { id, workspaceId },
    select: { status: true, processingPhase: true },
  });
  // A prior acknowledgement remains durable even if a password retry lost its
  // response while holding the finalization lease. Its temporary parts are gone.
  const acknowledgedSource = row.state === "done" || (row.state === "finalizing" && row.response !== null);
  const retrySavedPassword = Boolean((acknowledgedSource || row.state === "uploading") && password && isUploadPdf(row.fileName, row.contentType) &&
    saved?.status === "failed" && saved.processingPhase === "password_required");
  if (row.state === "done" && !retrySavedPassword)
    return Response.json(row.response ?? { received: true });
  if (saved?.status === "done") {
    await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"='done',"leaseUntil"=NULL WHERE "id"=${id}`;
    await cleanup(row).catch(() => {});
    return Response.json({ received: true, canonicalImportFileId: id });
  }
  const claimed =
    await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"='finalizing',"leaseUntil"=CURRENT_TIMESTAMP+INTERVAL '6 minutes' WHERE "id"=${id} AND "expiresAt">CURRENT_TIMESTAMP AND ("state"='uploading' OR ("state"='done' AND ${retrySavedPassword}) OR ("state"='finalizing' AND "leaseUntil"<CURRENT_TIMESTAMP))`;
  if (!claimed)
    return Response.json(
      { error: "Upload is being finalized. Check its status before retrying.", code: "NATIVE_UPLOAD_FINALIZING" },
      { status: 409 },
    );
  const finalizationStarted = performance.now();
  try {
    let forwarded: Request;
    let pdfByteAssemblyMs: number | undefined;
    let assembledSource: Uint8Array | undefined;
    if (retrySavedPassword) {
      forwarded = new Request(request.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unlockSavedPdf: true, password, importMode }),
      });
    } else {
      const assemblyStartedAt = performance.now();
      const bytes = await measureImportTiming(id, "native_source_assembly", () => assembleUpload(row));
      if (isUploadPdf(row.fileName, row.contentType)) pdfByteAssemblyMs = performance.now() - assemblyStartedAt;
      const problem = validateImportFileBytes({
        fileName: row.fileName,
        contentType: row.contentType,
        bytes,
      });
      if (problem) throw new NativeInputError(problem);
      const form = new FormData();
      assembledSource = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      // Form fields only. The verified buffer stays in process and avoids a
      // second multipart serialization and parse of the entire upload.
      form.set("workspaceId", workspaceId);
      if (password) form.set("password", password);
      if (importMode) form.set("importMode", importMode);
      if (cameraPhoto && isUploadPhoto(row.fileName, row.contentType)) form.set("cameraPhoto", "1");
      if (deviceText) form.set("deviceText", JSON.stringify(deviceText));
      const hint = isUploadPhoto(row.fileName, row.contentType) ? normalizeReceiptCaptureLocation(suppliedLocation) : null;
      if (hint) form.set("receiptCaptureLocation", JSON.stringify(hint));
      forwarded = new Request(request.url, { method: "POST", body: form });
    }
    const result = await withMobileRequestContext(userId, forwarded, () =>
      withCompletedNativeUpload(() => processor(forwarded, id),
        {
          ...(isUploadPdf(row.fileName, row.contentType) ? {
            pdfFinalizationMs: performance.now() - finalizationStarted, pdfByteAssemblyMs,
          } : {}),
          ...(assembledSource ? { source: { id, name: row.fileName, type: row.contentType, bytes: assembledSource } } : {}),
        }),
    );
    let savedPasswordRequired = false;
    if (result.status === 422) {
      const rejected = await result.clone().json().catch(() => null);
      const reason = nativeUploadRejection(rejected?.code);
      savedPasswordRequired = reason === "password_required" && isUploadPdf(row.fileName, row.contentType);
      console.info(savedPasswordRequired ? "[native-upload-password]" : "[native-upload-rejected]", { reason, passwordSupplied: Boolean(password) });
      void capturePostHogServerEvent("import_client_stage", userId, {
        stage: savedPasswordRequired ? "native_upload_password_requested" : "native_upload_completion_rejected",
        status: 422,
        ...(savedPasswordRequired ? { outcome: "input_required" } : { upload_rejection: reason }),
        ...(reason === "non_financial_file" && /^I-108-[A-Z-]+$/.test(rejected?.reasonCode ?? "")
          ? { rejection_reason_code: rejected.reasonCode } : {}),
      }).catch(() => {});
    }
    if (result.ok || savedPasswordRequired) {
      const fullResponse = savedPasswordRequired
        ? { canonicalImportFileId: id, status: "password_required" }
        : await result.clone().json();
      const response = Object.fromEntries(
        [
          "ok",
          "status",
          "queued",
          "duplicate",
          "canonicalImportFileId",
          "confirmedTransactionsCount",
          "visibleImportComplete",
        ]
          .filter((key) => fullResponse[key] !== undefined)
          .map((key) => [key, fullResponse[key]]),
      );
      await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"='done',"leaseUntil"=NULL,"response"=${JSON.stringify(response)}::jsonb WHERE "id"=${id}`;
      // Failure to remove temporary parts must not turn a durable acknowledgement into an upload failure.
      await cleanup(row).catch(() => {});
    } else
      await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"=${acknowledgedSource ? "done" : "uploading"},"leaseUntil"=NULL WHERE "id"=${id}`;
    return result;
  } catch (error) {
    await prisma.$executeRaw`UPDATE "NativeUploadSession" SET "state"=${acknowledgedSource ? "done" : "uploading"},"leaseUntil"=NULL WHERE "id"=${id}`;
    throw error;
  }
}
