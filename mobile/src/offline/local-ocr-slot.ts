// Reserve the slot before preparing a temporary file. Upload OCR can outlive
// the transport's wait, so release it only after the native read and cleanup.
let available: Promise<void> | undefined;

export async function tryRunLocalOcr<T>(run: () => Promise<T>): Promise<T | undefined> {
  if (available) return undefined;
  let release!: () => void;
  available = new Promise<void>(resolve => { release = resolve; });
  try {
    return await run();
  } finally {
    available = undefined;
    release();
  }
}

// An offline bill needs its own local reading even when another import is busy.
export async function runQueuedLocalOcr<T>(run: () => Promise<T>) {
  while (available) await available;
  return tryRunLocalOcr(run);
}
