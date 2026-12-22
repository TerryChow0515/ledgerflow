type PwaUpdateListener = (available: boolean) => void;

let updateAvailable = false;
let triggerUpdateFn: (() => Promise<void>) | null = null;
const listeners = new Set<PwaUpdateListener>();

export function notifyPwaUpdateAvailable(updater: () => Promise<void>): void {
  triggerUpdateFn = updater;
  updateAvailable = true;
  for (const fn of listeners) {
    fn(true);
  }
}

export function dismissPwaUpdateBanner(): void {
  updateAvailable = false;
  for (const fn of listeners) {
    fn(false);
  }
}

export function subscribePwaUpdate(listener: PwaUpdateListener): () => void {
  listeners.add(listener);
  listener(updateAvailable);
  return () => {
    listeners.delete(listener);
  };
}

export async function applyPwaUpdate(): Promise<void> {
  const fn = triggerUpdateFn;
  updateAvailable = false;
  for (const listener of listeners) {
    listener(false);
  }
  if (fn) {
    await fn();
  } else if (typeof window !== 'undefined') {
    window.location.reload();
  }
}
