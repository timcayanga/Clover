// One writer per open bill. Retain edits made during a slow PATCH and merge
// them with the acknowledged bill before sending the next change.
export function billWriter<T extends object, R>(
  write: (patch: T) => Promise<R>,
  acknowledge: (result: R, newer: boolean) => void,
  failed: (error: unknown) => void,
) {
  let pending: T | undefined,
    running = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  async function flush() {
    clearTimeout(timer);
    if (running || !pending) return;
    running = true;
    const patch = pending,
      callbacks = waiting;
    pending = undefined;
    waiting = [];
    try {
      const result = await write(patch);
      acknowledge(result, !!pending);
      callbacks.forEach((c) => c.resolve());
    } catch (error) {
      const newer = !!pending;
      pending = Object.assign({}, patch, pending);
      failed(error);
      callbacks.forEach((c) => c.reject(error));
      if (!newer) {
        running = false;
        return;
      }
    }
    running = false;
    if (pending) void flush();
  }
  return {
    flush,
    enqueue(patch: T, delay = 0) {
      pending = Object.assign({}, pending, patch);
      const promise = new Promise<void>((resolve, reject) =>
        waiting.push({ resolve, reject }),
      );
      clearTimeout(timer);
      if (delay) timer = setTimeout(flush, delay);
      else void flush();
      return promise;
    },
  };
}
