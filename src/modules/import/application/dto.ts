import "server-only";

/** Values required to create a company during install or import. */
export interface NewCompanyInputDto {
  name: string;
  timezone: string;
  workingDays: number[];
}

/** Plain representation of a created company (never includes logo bytes). */
export interface CreatedCompanyDto {
  id: string;
  name: string;
  timezone: string;
  workingDays: number[];
  allowancePolicy: string;
  deletionGrace: boolean;
  managersSeeDetails: boolean;
  approvalMode: string;
  colleagueVisibility: string;
  departmentScoping: boolean;
  theme: string;
  accentColor: string | null;
  corners: string;
  requestStyle: string;
  layout: string;
  logoSha256: string | null;
  logoType: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
}
