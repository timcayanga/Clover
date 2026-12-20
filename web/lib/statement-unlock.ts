import { prisma } from "./prisma";
import { preflightPdfPassword } from "./import-file-text.server";

// Only explicit, verified unlocks may leave password_required. Ordinary progress
// updates must still lose races with cancellation, review and completion.
export async function claimStatementUnlock(
  id: string,
  workspaceId: string,
  bytes: Uint8Array,
  password: string,
) {
  await preflightPdfPassword(bytes, password, true);
  const result = await prisma.importFile.updateMany({
    where: {
      id,
      workspaceId,
      confirmedAt: null,
      rawPurgedAt: null,
      transactions: { none: {} },
      status: "failed",
      processingPhase: "password_required",
      confirmedTransactionsCount: 0,
    },
    data: {
      status: "processing",
      processingPhase: "reading_account_details",
      processingMessage: "Reading statement…",
    },
  });
  return result.count === 1;
}
