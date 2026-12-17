import { canAdminister } from "@/domain/admin-permissions";
import type { Actor } from "@/domain/actor";

/** Levels are managed by admins only, within their own company. */
export function canManageLevels(actor: Pick<Actor, "role">): boolean {
  return canAdminister(actor);
}
