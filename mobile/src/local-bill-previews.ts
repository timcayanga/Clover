import type { deviceRegisterPreview } from "../../shared/register-preview";

export type LocalBillPreview = NonNullable<ReturnType<typeof deviceRegisterPreview>>;
type Pending = { id: string; profile: string; preview: LocalBillPreview };
let pending: Pending[] = [];
const listeners = new Set<() => void>();
export const getLocalBillPreviews = () => pending;
export function subscribeLocalBillPreviews(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setLocalBillPreview(id: string, profile: string, preview: LocalBillPreview | null) {
  if (!preview && !pending.some(p => p.id === id)) return;
  pending = pending.filter(p => p.id !== id);
  if (preview) pending.push({id,profile,preview});
  for (const listener of listeners) listener();
}
