/** Facts attached to a `deletion_blocked` error. */
export interface DeletionBlockers {
  readonly stillActive: boolean;
  readonly reports: readonly { readonly id: string; readonly name: string }[];
  readonly pendingApprovals: number;
  readonly lastAdmin: boolean;
}

/** Facts behind an `insufficient_balance` error. */
export interface BalanceShortfallDetails {
  readonly year: number;
  readonly requested: number;
  readonly remaining: number;
  readonly yearsSpanned: number;
  readonly person?: string;
}

/** Holidays inside a requested range that has no working days. */
export interface NoWorkingDaysDetails {
  readonly holidays: readonly { readonly date: string; readonly name: string }[];
}

/** The input field an `invalid_input` error is about. */
export interface InvalidFieldDetails {
  readonly field: string;
}

export type DomainErrorDetails = BalanceShortfallDetails | DeletionBlockers | NoWorkingDaysDetails | InvalidFieldDetails;
