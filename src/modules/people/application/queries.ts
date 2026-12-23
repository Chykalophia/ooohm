import "server-only";
/**
 * Leaf DTO wrappers over the people repositories, exposed through `read-model.ts`.
 * Imports only `./dto`, `../infrastructure/*`, `@/db/types`, and `@/domain/*` so
 * `read-model.ts` stays cycle-free.
 */
import type { Executor, Transaction } from "@/db/types";
import { deleteSignInOf as deleteSignInOfRow } from "@/modules/people/infrastructure/drizzle-person-deletion.repository";
import {
  countDepartmentMembers as countDepartmentMembersQuery,
  countLevelMembers as countLevelMembersQuery,
  findActorById as findActorByIdRow,
  findContacts as findContactsRows,
  findMember as findMemberRow,
  findMembers as findMembersRows,
  findPerson as findPersonRow,
  findPersonByEmail as findPersonByEmailRow,
  insertPerson as insertPersonRow,
  listActiveAdmins as listActiveAdminsRows,
  listActiveMembers as listActiveMembersRows,
  listPeopleNames as listPeopleNamesRows,
  lockMember as lockMemberRow,
  lockMembers as lockMembersQuery,
  lockPerson as lockPersonRow,
  updatePerson as updatePersonRow,
} from "@/modules/people/infrastructure/drizzle-users.repository";
import type {
  ActiveMemberDto,
  DeletedSignInCountsDto,
  InsertPersonInput,
  PersonActorDto,
  PersonContactDto,
  PersonDto,
  PersonMemberDto,
  PersonNameDto,
  PersonWithCompanyDto,
  UpdatePersonInput,
} from "./dto";

export function toPersonDto(row: PersonDto): PersonDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    departmentId: row.departmentId,
    levelId: row.levelId,
    managerId: row.managerId,
    canSelfApprove: row.canSelfApprove,
    isActive: row.isActive,
    createdAt: row.createdAt,
    scrubScheduledAt: row.scrubScheduledAt,
  };
}

function toPersonWithCompanyDto(row: PersonWithCompanyDto): PersonWithCompanyDto {
  return {
    ...toPersonDto(row),
    companyId: row.companyId,
  };
}

function toPersonMemberDto(row: PersonMemberDto): PersonMemberDto {
  return {
    id: row.id,
    role: row.role,
    canSelfApprove: row.canSelfApprove,
    managerId: row.managerId,
    departmentId: row.departmentId,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

function toActiveMemberDto(row: ActiveMemberDto): ActiveMemberDto {
  return {
    id: row.id,
    createdAt: row.createdAt,
  };
}

function toPersonContactDto(row: PersonContactDto): PersonContactDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isActive: row.isActive,
  };
}

function toPersonNameDto(row: PersonNameDto): PersonNameDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    isActive: row.isActive,
    role: row.role,
    deleted: row.deleted,
  };
}

function toPersonActorDto(row: PersonActorDto): PersonActorDto {
  return {
    id: row.id,
    companyId: row.companyId,
    role: row.role,
    canSelfApprove: row.canSelfApprove,
    isActive: row.isActive,
  };
}

export async function countDepartmentMembers(ex: Executor, departmentId: string): Promise<number> {
  return countDepartmentMembersQuery(ex, departmentId);
}

export async function countLevelMembers(ex: Executor, levelId: string): Promise<number> {
  return countLevelMembersQuery(ex, levelId);
}

export async function deleteSignInOf(
  tx: Transaction,
  person: { id: string; email: string },
): Promise<DeletedSignInCountsDto> {
  const counts = await deleteSignInOfRow(tx, person);
  return {
    sessions: counts.sessions,
    accounts: counts.accounts,
    passkeys: counts.passkeys,
    verifications: counts.verifications,
    calendarFeeds: counts.calendarFeeds,
  };
}

export async function findActorById(ex: Executor, userId: string): Promise<PersonActorDto | undefined> {
  const row = await findActorByIdRow(ex, userId);
  return row ? toPersonActorDto(row) : undefined;
}

export async function findContacts(
  ex: Executor,
  companyId: string,
  ids: readonly string[],
): Promise<PersonContactDto[]> {
  const rows = await findContactsRows(ex, companyId, ids);
  return rows.map(toPersonContactDto);
}

export async function findMember(
  ex: Executor,
  companyId: string,
  userId: string,
): Promise<PersonMemberDto | undefined> {
  const row = await findMemberRow(ex, companyId, userId);
  return row ? toPersonMemberDto(row) : undefined;
}

export async function findMembers(
  ex: Executor,
  companyId: string,
  userIds: readonly string[],
): Promise<PersonMemberDto[]> {
  const rows = await findMembersRows(ex, companyId, userIds);
  return rows.map(toPersonMemberDto);
}

export async function findPerson(
  ex: Executor,
  companyId: string,
  userId: string,
): Promise<PersonDto | undefined> {
  const row = await findPersonRow(ex, companyId, userId);
  return row ? toPersonDto(row) : undefined;
}

export async function findPersonByEmail(
  ex: Executor,
  email: string,
): Promise<PersonWithCompanyDto | undefined> {
  const row = await findPersonByEmailRow(ex, email);
  return row ? toPersonWithCompanyDto(row) : undefined;
}

export async function insertPerson(tx: Transaction, values: InsertPersonInput): Promise<PersonDto> {
  const row = await insertPersonRow(tx, values);
  return toPersonDto(row);
}

export async function listActiveAdmins(ex: Executor, companyId: string): Promise<PersonMemberDto[]> {
  const rows = await listActiveAdminsRows(ex, companyId);
  return rows.map(toPersonMemberDto);
}

export async function listActiveMembers(ex: Executor, companyId: string): Promise<ActiveMemberDto[]> {
  const rows = await listActiveMembersRows(ex, companyId);
  return rows.map(toActiveMemberDto);
}

export async function listPeopleNames(
  ex: Executor,
  companyId: string,
  options: { includeDeleted?: boolean } = {},
): Promise<PersonNameDto[]> {
  const rows = await listPeopleNamesRows(ex, companyId, options);
  return rows.map(toPersonNameDto);
}

export async function lockMember(
  tx: Transaction,
  companyId: string,
  userId: string,
): Promise<PersonMemberDto | undefined> {
  const row = await lockMemberRow(tx, companyId, userId);
  return row ? toPersonMemberDto(row) : undefined;
}

export async function lockMembers(
  tx: Transaction,
  companyId: string,
  userIds: readonly string[],
): Promise<void> {
  return lockMembersQuery(tx, companyId, userIds);
}

export async function lockPerson(
  tx: Transaction,
  companyId: string,
  userId: string,
): Promise<PersonDto | undefined> {
  const row = await lockPersonRow(tx, companyId, userId);
  return row ? toPersonDto(row) : undefined;
}

export async function updatePerson(
  tx: Transaction,
  companyId: string,
  userId: string,
  set: UpdatePersonInput,
): Promise<PersonDto> {
  const row = await updatePersonRow(tx, companyId, userId, set);
  return toPersonDto(row);
}
