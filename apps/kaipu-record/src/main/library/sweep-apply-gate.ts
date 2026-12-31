import { SWEEP_APPLY_QUIT_TIMEOUT_MS, waitForApplyWithin } from "./sweep-apply-wait";

export interface SweepApplyGate {
  hasPending(): boolean;
  wait(): Promise<void>;
}

export class SweepApplyQuitGate {
  private waiting: Promise<void> | null = null;
  private deadlinePassed = false;

  constructor(
    private readonly deps: {
      gate(): SweepApplyGate | null;
      proceed(): void;
      timeoutMs?: number;
    },
  ) {}

  holdIfPending(): boolean {
    const gate = this.deps.gate();
    if (!gate?.hasPending()) {
      this.deadlinePassed = false;
      return false;
    }
    if (this.deadlinePassed) return false;
    if (!this.waiting) {
      this.waiting = waitForApplyWithin(
        gate.wait,
        this.deps.timeoutMs ?? SWEEP_APPLY_QUIT_TIMEOUT_MS,
      ).then((completed) => {
        this.waiting = null;
        if (!completed) this.deadlinePassed = true;
        this.deps.proceed();
      });
    }
    return true;
  }

  async waitBeforeUpdateInstall(): Promise<void> {
    const gate = this.deps.gate();
    await waitForApplyWithin(
      gate?.wait ?? null,
      this.deps.timeoutMs ?? SWEEP_APPLY_QUIT_TIMEOUT_MS,
    );
  }
}
