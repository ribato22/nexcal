"use server";

import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { lockProviderSchedule } from "@/lib/provider-slots";
import { clearCalendarConnection, clearCalendarLink } from "@/lib/gcal-link";
import { auth } from "@/lib/auth";
import { hash } from "bcryptjs";
import { z } from "zod";
import { revalidatePath } from "next/cache";

// ============================================================
// Get Staff Members (OWNER only)
// ============================================================
export async function getStaffMembers() {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "OWNER") return [];

  const orgId = session.user.organizationId;
  if (!orgId) return [];

  return prisma.user.findMany({
    where: { organizationId: orgId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      deactivatedAt: true,
      createdAt: true,
      _count: { select: { serviceTypes: true, bookings: true } },
    },
    orderBy: [{ role: "asc" }, { name: "asc" }],
  });
}

// ============================================================
// Create Staff (OWNER only)
// ============================================================

const createStaffSchema = z.object({
  role: z.enum(["STAFF", "RECEPTIONIST"]),
  name: z.string().min(2, "Nama minimal 2 karakter.").max(100),
  email: z.string().email("Format email tidak valid."),
  password: z.string().min(6, "Password minimal 6 karakter."),
});

export interface CreateStaffResult {
  success: boolean;
  error: string | null;
}

export async function createStaffAction(
  _prevState: CreateStaffResult,
  formData: FormData
): Promise<CreateStaffResult> {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "OWNER") {
    return { success: false, error: "Unauthorized — hanya OWNER yang dapat menambah staf." };
  }

  const orgId = session.user.organizationId;
  if (!orgId) {
    return { success: false, error: "Anda belum terhubung ke organisasi." };
  }

  const raw = {
    role: formData.get("role") ?? "STAFF",
    name: formData.get("name") as string,
    email: formData.get("email") as string,
    password: formData.get("password") as string,
  };

  const parsed = createStaffSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || "Data tidak valid." };
  }

  const { name, email, password } = parsed.data;

  // Check duplicate email
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (existing) {
    return { success: false, error: "Email sudah terdaftar." };
  }

  const hashedPassword = await hash(password, 10);

  // Get org for clinicName
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { name: true },
  });

  await prisma.user.create({
    data: {
      name,
      email,
      hashedPassword,
      role: parsed.data.role,
      organizationId: orgId,
      clinicName: org?.name || null,
    },
  });

  revalidatePath("/admin/staff");
  return { success: true, error: null };
}

// ============================================================
// Update Staff (OWNER only) — name, email, role
// ============================================================

const updateStaffSchema = z.object({
  name: z.string().min(2, "Nama minimal 2 karakter.").max(100),
  email: z.string().email("Format email tidak valid."),
  role: z.enum(["OWNER", "STAFF", "RECEPTIONIST"], { message: "Pilih peran yang tersedia." }),
  password: z.string().min(6, "Password minimal 6 karakter.").optional().or(z.literal("")),
});

export async function updateStaffAction(
  staffId: string,
  formData: FormData
): Promise<CreateStaffResult> {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "OWNER") {
    return { success: false, error: "Unauthorized" };
  }

  const orgId = session.user.organizationId;
  if (!orgId) return { success: false, error: "Organisasi tidak ditemukan." };

  const raw = {
    name: formData.get("name") as string,
    email: formData.get("email") as string,
    role: formData.get("role") as string,
    password: (formData.get("password") as string) || "",
  };

  const parsed = updateStaffSchema.safeParse(raw);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message || "Data tidak valid." };
  }

  // Verify staff belongs to this org
  const staff = await prisma.user.findFirst({
    where: { id: staffId, organizationId: orgId, deactivatedAt: null },
  });
  if (!staff) return { success: false, error: "Staf tidak ditemukan." };

  // Check email conflict (if changed)
  if (parsed.data.email !== staff.email) {
    const existing = await prisma.user.findUnique({
      where: { email: parsed.data.email },
      select: { id: true },
    });
    if (existing) {
      return { success: false, error: "Email sudah digunakan oleh user lain." };
    }
  }

  // Prevent demoting yourself
  if (staffId === session.user.id && parsed.data.role !== "OWNER") {
    return { success: false, error: "Anda tidak dapat menurunkan role Anda sendiri." };
  }

  // Build update data
  const updateData: Record<string, unknown> = {
    name: parsed.data.name,
    email: parsed.data.email,
    role: parsed.data.role,
  };

  // Hash new password if provided
  if (parsed.data.password && parsed.data.password.length >= 6) {
    updateData.hashedPassword = await hash(parsed.data.password, 10);
  }

  if (parsed.data.role === "RECEPTIONIST") {
    const changed = await prisma.$transaction(async tx => {
      // Booking creation holds this same practitioner lock before checking eligibility.
      await lockProviderSchedule(tx, staffId);
      return tx.user.updateMany({
        where: { id: staffId, organizationId: orgId, deactivatedAt: null, bookings: { none: {
          status: { in: ["PENDING", "CONFIRMED"] }, endTime: { gt: new Date() },
        } } },
        data: { ...updateData, ...clearCalendarLink, calendarSubscriptionHash: null },
      });
    });
    if (!changed.count) return { success: false, error: "Selesaikan kunjungan aktif praktisi sebelum mengubah perannya menjadi resepsionis." };
  } else {
    const changed = await prisma.user.updateMany({ where: { id: staffId, organizationId: orgId, deactivatedAt: null }, data: updateData });
    if (!changed.count) return { success: false, error: "Staf sudah tidak aktif." };
  }

  revalidatePath("/admin/staff");
  return { success: true, error: null };
}

// ============================================================
// Deactivate staff while preserving the practitioner and their booking history.
// ============================================================

export async function deactivateStaffAction(staffId: string): Promise<CreateStaffResult> {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "OWNER") {
    return { success: false, error: "Unauthorized" };
  }

  const orgId = session.user.organizationId;
  if (!orgId) return { success: false, error: "Organisasi tidak ditemukan." };

  if (staffId === session.user.id) {
    return { success: false, error: "Anda tidak dapat menonaktifkan akun sendiri." };
  }
  const target = { id: staffId, organizationId: orgId, role: { in: ["STAFF", "RECEPTIONIST"] } } satisfies Prisma.UserWhereInput;
  // An UPDATE takes the same row lock as booking allocation. Repeating this action
  // preserves the original deactivation time, including when two owners submit it.
  const changed = await prisma.user.updateMany({
    where: { ...target, deactivatedAt: null },
    data: { deactivatedAt: new Date(), ...clearCalendarConnection, calendarSubscriptionHash: null, calendarFeedUrl: null },
  });
  if (!changed.count && !(await prisma.user.count({ where: { ...target, deactivatedAt: { not: null } } }))) {
    return { success: false, error: "Pilih akun staf atau resepsionis di klinik ini." };
  }

  revalidatePath("/admin/staff");
  revalidatePath("/admin/bookings");
  revalidatePath("/");
  return { success: true, error: null };
}
