/** The single pending "approve BUILD.md" wait, resolved by the status-bar command or cancelled. */
let current: { token: number; resolve: (approved: boolean) => void } | undefined;
let nextToken = 0;

export interface ApprovalWait {
  /** Identifies this wait, so a stale toast's Cancel cannot cancel a newer one. */
  token: number;
  /** True on approve(), false on cancelApproval() or when superseded by a newer wait. */
  result: Promise<boolean>;
}

export function beginApproval(): ApprovalWait {
  current?.resolve(false);
  const token = ++nextToken;
  const result = new Promise<boolean>((resolve) => {
    current = {
      token,
      resolve: (v) => {
        if (current?.token === token) current = undefined;
        resolve(v);
      },
    };
  });
  return { token, result };
}

/** Resolves the pending wait with true. Returns false when nothing was waiting. */
export function approve(): boolean {
  if (!current) return false;
  current.resolve(true);
  return true;
}

/** Cancels the pending wait; given a token, only if that wait is still the pending one. */
export function cancelApproval(token?: number): void {
  if (current && (token === undefined || token === current.token)) current.resolve(false);
}
