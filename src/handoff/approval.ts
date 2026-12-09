/** A single pending "approve BUILD.md" wait, resolved by the status-bar command or cancelled. */
let pending: ((approved: boolean) => void) | undefined;

/** Resolves true on approve(), false on cancel() (or when superseded by a newer wait). */
export function beginApproval(): Promise<boolean> {
  pending?.(false);
  return new Promise<boolean>((resolve) => {
    const me = (v: boolean) => {
      if (pending === me) pending = undefined;
      resolve(v);
    };
    pending = me;
  });
}

/** Resolves the pending wait with true; does nothing if none is pending. */
export function approve(): void {
  pending?.(true);
}

/** Resolves the pending wait with false; does nothing if none is pending. */
export function cancelApproval(): void {
  pending?.(false);
}
