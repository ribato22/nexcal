/**
 * ============================================================
 * NexCal — RBAC Utility (Role-Based Access Control)
 * ============================================================
 * Centralized helper for all admin actions.
 * Determines data scope based on the user's role:
 *   OWNER → sees all data in their organization
 *   STAFF → sees only their own data
 *   RECEPTIONIST → clinic bookings for scheduling; use getDeskBookingFilter
 * ============================================================
 */

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import type { Prisma, Role } from "@prisma/client";
import { cache } from "react";
import { redirect } from "next/navigation";

export interface RBACContext {
  userId: string;
  role: Role;
  organizationId: string | null;
}

export interface DataScope {
  /** Use this for Prisma `where` clauses — filters by userId or org member IDs */
  userFilter: { userId: string } | { userId: { in: string[] } };
  /** The authenticated user's ID */
  currentUserId: string;
  /** The authenticated user's role */
  role: "OWNER" | "STAFF";
  /** The organization ID (null for standalone users) */
  organizationId: string | null;
}

/**
 * Get the authenticated user's RBAC context and data scope.
 * Returns null if the user is not authenticated.
 *
 * Usage in server actions:
 * ```ts
 * const scope = await getDataScope();
 * if (!scope) return { error: "Unauthorized" };
 *
 * const bookings = await prisma.booking.findMany({
 *   where: { ...scope.userFilter, status: "PENDING" },
 * });
 * ```
 */
export async function getDataScope(): Promise<DataScope | null> {
  const session = await auth();
  if (!session?.user?.id) return null;

  // The login can outlive a role change or a move to another practice.
  const user = await prisma.user.findUnique({
    where: { id: session.user.id, deactivatedAt: null },
    select: { id: true, role: true, organizationId: true },
  });
  if (!user || user.role === "RECEPTIONIST") return null;
  const { id: userId, role, organizationId } = user;

  // STAFF: only sees their own data
  if (role !== "OWNER" || !organizationId) {
    return {
      userFilter: { userId },
      currentUserId: userId,
      role,
      organizationId,
    };
  }

  // OWNER: sees all organization members' data
  const orgMembers = await prisma.user.findMany({
    where: { organizationId },
    select: { id: true },
  });

  const memberIds = orgMembers.map((m: { id: string }) => m.id);

  return {
    userFilter: { userId: { in: memberIds } },
    currentUserId: userId,
    role: "OWNER",
    organizationId,
  };
}

export async function redirectReceptionist() {
  if ((await auth())?.user?.role === "RECEPTIONIST") redirect("/admin/bookings");
}

// Dashboard sections share one access check within the same server render.
export const getDashboardScope = cache(getDataScope);

// Keep the desk scope out of financial and practitioner queries. Evaluate clinic membership
// in the booking query itself, including the final write after an operator chooses a time.
export async function getDeskBookingFilter(): Promise<Prisma.BookingWhereInput | null> {
  const id = (await auth())?.user?.id;
  if (!id) return null;
  const desk = await prisma.user.findFirst({
    where: { id, role: { in: ["OWNER", "RECEPTIONIST"] }, deactivatedAt: null },
    select: { role: true, organizationId: true },
  });
  if (!desk) return null;
  const operator = { id, role: desk.role, deactivatedAt: null };
  if (!desk.organizationId) return desk.role === "OWNER" ? { user: { ...operator, organizationId: null } } : null;
  return { user: { organizationId: desk.organizationId, organization: { members: { some: operator } } } };
}

/**
 * Get all staff members in the current user's organization.
 * Returns empty array for STAFF role or users without an organization.
 */
export async function getOrgMembers(): Promise<
  Array<{ id: string; name: string; email: string; role: string }>
> {
  const session = await auth();
  if (!session?.user?.id) return [];

  const { role, organizationId } = session.user;

  if (role !== "OWNER" || !organizationId) return [];

  return prisma.user.findMany({
    where: { organizationId },
    select: { id: true, name: true, email: true, role: true },
    orderBy: { name: "asc" },
  });
}
