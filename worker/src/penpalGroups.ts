/**
 * Penpal Groups — color-themed groups linking penpals with their penpal coordinators.
 *
 * Scoping model for `penpal_coordinator` accounts:
 *   - A coordinator belongs to one or more groups (rows in penpal_group_members).
 *   - Their "scope" is every member (penpal or coordinator) of any group they belong to
 *     (which automatically includes themselves when they belong to >= 1 group, and is empty when ungrouped).
 *   - They may only oversee detainees with an ACTIVE correspondence match to a user in scope.
 */

export const PENPAL_GROUP_COLORS = ['blue', 'orange', 'green', 'purple', 'red', 'teal', 'pink', 'yellow'] as const;
export type PenpalGroupColor = (typeof PENPAL_GROUP_COLORS)[number];

export function isValidGroupColor(color: unknown): color is PenpalGroupColor {
  return typeof color === 'string' && (PENPAL_GROUP_COLORS as readonly string[]).includes(color);
}

/** Roles that may belong to a penpal group. */
export function isGroupEligibleRole(role: string | null | undefined): boolean {
  return role === 'penpal' || role === 'penpal_coordinator';
}

export function sanitizeGroupName(raw: unknown): { value?: string; error?: string } {
  if (typeof raw !== 'string') return { error: 'Group name must be a string' };
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return { error: 'Group name cannot be empty' };
  if (cleaned.length > 60) return { error: 'Group name must be 60 characters or fewer' };
  if (/^[=+@]/.test(cleaned)) return { error: 'Group name cannot start with =, +, or @' };
  return { value: cleaned };
}

/** SQL list of user ids in a coordinator's scope (all members of their groups; empty when ungrouped). Requires 1 bound param: coordinator user id. */
export const COORD_GROUP_MEMBERS_SQL = `(SELECT gm2.user_id FROM penpal_group_members gm2 WHERE gm2.group_id IN (SELECT gm1.group_id FROM penpal_group_members gm1 WHERE gm1.user_id = ?))`;

/**
 * SQL predicate: detainee (given column expression) has an active match to a member of one of the coordinator's groups.
 * Requires 1 bound param: [coordinatorUserId].
 * Ungrouped coordinators match zero rows.
 */
export function coordinatorDetaineeScopeSql(detaineeExpr: string): string {
  return `${detaineeExpr} IN (SELECT cp_cs.detainee_id FROM correspondence cp_cs WHERE cp_cs.detainee_id IS NOT NULL AND COALESCE(cp_cs.is_active, 1) = 1 AND cp_cs.penpal_user_id IN ${COORD_GROUP_MEMBERS_SQL})`;
}

/** O(1) access check starting from idx_correspondence_detainee_active instead of scanning all group matches. */
export async function coordinatorCanAccessDetainee(db: D1Database, coordinatorId: string, detaineeId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS ok
     FROM correspondence cp
     INNER JOIN penpal_group_members gm2 ON gm2.user_id = cp.penpal_user_id
     INNER JOIN penpal_group_members gm1 ON gm1.group_id = gm2.group_id
     WHERE cp.detainee_id = ?
       AND COALESCE(cp.is_active, 1) = 1
       AND gm1.user_id = ?
     LIMIT 1`
  ).bind(detaineeId, coordinatorId).first();
  return Boolean(row);
}

/** True when `targetUserId` shares at least one group with `coordinatorId` (including self if grouped; false if ungrouped). */
export async function coordinatorCanAssignUser(db: D1Database, coordinatorId: string, targetUserId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS ok
     FROM penpal_group_members gm2
     INNER JOIN penpal_group_members gm1 ON gm1.group_id = gm2.group_id
     WHERE gm2.user_id = ? AND gm1.user_id = ?
     LIMIT 1`
  ).bind(targetUserId, coordinatorId).first();
  return Boolean(row);
}
