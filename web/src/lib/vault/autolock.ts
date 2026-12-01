// Auto-lock (design section 6, user decision 2026-12-01): after 5 minutes without input, on `pagehide` and
// on `freeze`, and again on `pageshow` from the back/forward cache, so a restored page comes back locked.
// Not on `visibilitychange`: switching tabs must not lock.

export const IDLE_LOCK_MS = 5 * 60 * 1000;
export const ACTIVITY_EVENTS: readonly string[] = ["pointerdown", "keydown", "wheel", "touchstart"];

export interface AutoLockTargets {
  readonly window: EventTarget;
  readonly document: EventTarget;
  readonly setTimeout?: (fn: () => void, ms: number) => unknown;
  readonly clearTimeout?: (id: unknown) => void;
}

/** Calls `lock` on those events. Returns a function that removes every listener and the timer. */
export function installAutoLock(lock: () => void, targets: AutoLockTargets, idleMs: number = IDLE_LOCK_MS): () => void {
  const set = targets.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clear = targets.clearTimeout ?? ((id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>));
  let timer: unknown;
  const restart = () => {
    if (timer !== undefined) clear(timer);
    timer = set(lock, idleMs);
  };
  const onPageShow = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) lock();
  };
  const passive = { passive: true } as const;
  for (const type of ACTIVITY_EVENTS) targets.window.addEventListener(type, restart, passive);
  targets.window.addEventListener("pagehide", lock);
  targets.window.addEventListener("pageshow", onPageShow);
  targets.document.addEventListener("freeze", lock);
  restart();
  return () => {
    for (const type of ACTIVITY_EVENTS) targets.window.removeEventListener(type, restart);
    targets.window.removeEventListener("pagehide", lock);
    targets.window.removeEventListener("pageshow", onPageShow);
    targets.document.removeEventListener("freeze", lock);
    if (timer !== undefined) clear(timer);
    timer = undefined;
  };
}
