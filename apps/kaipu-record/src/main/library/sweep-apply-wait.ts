export const SWEEP_APPLY_QUIT_TIMEOUT_MS = 10_000;

export function waitForApplyWithin(
  wait: (() => Promise<void>) | null,
  timeoutMs: number = SWEEP_APPLY_QUIT_TIMEOUT_MS,
): Promise<boolean> {
  if (!wait) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (completed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(completed);
    };
    timer = setTimeout(() => finish(false), timeoutMs);
    void wait().then(
      () => finish(true),
      () => finish(true),
    );
  });
}
