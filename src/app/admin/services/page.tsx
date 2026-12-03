import { redirectReceptionist } from "@/lib/rbac";
import "@/components/admin/operations.css";
import "./services.css";
import { prisma } from "@/lib/prisma";
import { getDataScope } from "@/lib/rbac";
import { isPaymentEnabled } from "@/lib/payment/core";
import { calculatePaymentAmount } from "@/lib/payment/amount";
import { formatRupiah } from "@/components/booking/payment-details";
import { AddServiceButton, ServiceCardActions } from "@/components/admin/service-form";

interface ServiceWithProvider {
  id: string;
  name: string;
  duration: number;
  bufferTime: number;
  price: number;
  dpPercentage: number;
  description: string | null;
  isActive: boolean;
  isVirtual: boolean;
  color: string | null;
  user?: { name: string };
}

export default async function ServicesPage() {
  await redirectReceptionist();
  const scope = await getDataScope();
  if (!scope) return null;

  const isOwner = scope.role === "OWNER";

  const [onlinePayment, services]: [boolean, ServiceWithProvider[]] = await Promise.all([
    isPaymentEnabled(scope.organizationId),
    prisma.serviceType.findMany({
      where: { ...scope.userFilter, user: { deactivatedAt: null } },
      select: {
        id: true,
        name: true,
        duration: true,
        bufferTime: true,
        price: true,
        dpPercentage: true,
        description: true,
        isActive: true,
        isVirtual: true,
        color: true,
        ...(isOwner ? { user: { select: { name: true } } } : {}),
      },
      orderBy: { name: "asc" },
    }),
  ]);

  return (
    <div className="nc-page ops-page">
      <header className="ops-header"><div><h1 className="nc-title">Layanan</h1>
        <p>Kelola tarif, durasi, dan penyedia layanan yang dapat dipesan pasien.</p></div>
        <AddServiceButton onlinePayment={onlinePayment} /></header>
      <section className="ops-sheet" aria-label="Katalog layanan">
        <div className="ops-sheet-head"><h2>Katalog layanan</h2>
          <span className="ops-count">{services.filter(service => service.isActive).length} aktif dari {services.length}</span></div>
        {services.length === 0 ? (
          <div className="ops-empty"><h3>Belum ada layanan</h3><p>Pilih Tambah Layanan untuk mengatur tarif dan durasi pertama.</p></div>
        ) : (
          <ul className="ops-catalog">
            {services.map(service => (
              <li key={service.id} className="ops-service">
                <div className="ops-service-identity">
                  <span aria-hidden="true" className="ops-service-dot" style={{backgroundColor: service.color || "var(--nc-accent)"}} />
                  <div><h3>{service.name}</h3>
                    {service.description && <p>{service.description}</p>}
                    <div className="ops-inline-meta">
                      <span>{service.isVirtual ? "Daring" : "Tatap muka"}</span>
                      {isOwner && service.user && <span>{service.user.name}</span>}
                    </div>
                  </div>
                </div>
                <dl className="ops-service-facts">
                  <div><dt>Durasi</dt><dd>{service.duration} menit</dd>
                    {service.bufferTime > 0 && <small>Jeda {service.bufferTime} menit</small>}</div>
                  <div><dt>Tarif</dt><dd>{service.price > 0 ? formatRupiah(service.price) : "Gratis"}</dd>
                    {service.price > 0 && <small>{!onlinePayment ? "Bayar di kasir" :
                      calculatePaymentAmount(service.price, service.dpPercentage) < service.price ?
                        `DP ${service.dpPercentage}%` : "Bayar penuh saat reservasi"}</small>}</div>
                </dl>
                <span className={service.isActive ? "ops-pill good" : "ops-pill"}>{service.isActive ? "Aktif" : "Nonaktif"}</span>
                <div className="ops-service-action"><ServiceCardActions service={service} onlinePayment={onlinePayment} /></div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
