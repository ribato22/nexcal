async function createReturnVisitClinic(prisma, { requireEmpty = true } = {}) {
  if (Intl.DateTimeFormat().resolvedOptions().timeZone !== "Asia/Jakarta") {
    throw Error("Gunakan zona waktu Asia/Jakarta untuk klinik latihan.");
  }
  const { randomUUID, randomBytes } = await import("node:crypto");
  const { hash } = await import("bcryptjs");
  const { addDays, addMinutes, format, set, startOfDay } = await import("date-fns");
  const { id } = await import("date-fns/locale");
  const password = randomBytes(18).toString("base64url");
  const hashedPassword = await hash(password, 12);
  const email = `rani-${randomUUID().slice(0, 8)}@example.invalid`;
  const today = startOfDay(new Date());
  const target = addDays(today, 2);
  const previous = addDays(today, -1);
  const targetDate = format(target, "yyyy-MM-dd");
  const targetLabel = format(target, "EEEE, d MMMM yyyy", { locale: id });

  const organizationId = await prisma.$transaction(async tx => {
    if (requireEmpty && (await tx.organization.count() || await tx.user.count())) {
      throw Error("Database klinik latihan sudah berisi data. Mulai sesi dengan database latihan baru.");
    }
    const clinic = await tx.organization.create({ data: { name: "Klinik latihan kunjungan ulang", slug: randomUUID() } });
    await tx.user.create({ data: {
      organizationId: clinic.id, role: "RECEPTIONIST", name: "Rani Simulasi", email, hashedPassword,
    } });
    for (const name of ["Dr. Intan (simulasi)", "Dr. Budi (simulasi)"]) {
      const provider = await tx.user.create({
        data: {
          organizationId: clinic.id, role: "STAFF", name, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
          dateOverrides: { create: { date: new Date(targetDate), isBlocked: false, startTime: "10:30", endTime: "11:30" } },
          serviceTypes: { create: { name: "Konsultasi simulasi", price: 350000, duration: 30 } },
        },
        include: { serviceTypes: true },
      });
      if (name !== "Dr. Intan (simulasi)") continue;
      const visit = { userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, patientPhone: "0000000000", totalPrice: 350000 };
      const oldStart = set(previous, { hours: 10 });
      const reserved = set(target, { hours: 10, minutes: 30 });
      await tx.booking.createMany({ data: [
        { ...visit, date: new Date(format(previous, "yyyy-MM-dd")), patientName: "Ayu Simulasi",
          status: "COMPLETED", startTime: oldStart, endTime: addMinutes(oldStart, 30) },
        { ...visit, date: new Date(targetDate), patientName: "Slot simulasi",
          status: "CONFIRMED", startTime: reserved, endTime: addMinutes(reserved, 30) },
      ] });
    }
    return clinic.id;
  }, { isolationLevel: "Serializable" });
  return { organizationId, email, password, targetDate, targetLabel };
}

async function seed() {
  const address = process.env.DATABASE_URL;
  const url = address && URL.canParse(address) ? new URL(address) : null;
  if (process.env.NEXCAL_RETURN_VISIT_STUDY !== "1" || url?.hostname !== "db" || url.pathname !== "/nexcal_return_visit_study") {
    throw Error("Jalankan penyiapan dari perintah klinik latihan.");
  }
  const { PrismaClient } = await import("@prisma/client/index.js");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: address }) });
  try {
    console.log(JSON.stringify(await createReturnVisitClinic(prisma)));
  } finally {
    await prisma.$disconnect();
  }
}

module.exports = { createReturnVisitClinic };
if (require.main === module) seed().catch(error => { console.error(error.message); process.exitCode = 1; });
