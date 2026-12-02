"use client";

import { OperationsDialog } from "./operations-dialog";

import { useState, useActionState, useTransition } from "react";
import { createStaffAction, updateStaffAction, deleteStaffAction, type CreateStaffResult } from "@/actions/staff";
import { format } from "date-fns";
import { id as idLocale } from "date-fns/locale";

interface StaffMember {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: Date;
  _count: { serviceTypes: number; bookings: number };
}

function RoleBadge({ role }: { role: string }) {
  const label = role === "OWNER" ? "Pemilik" : role === "RECEPTIONIST" ? "Resepsionis" : "Staf";
  return <span className={role === "OWNER" ? "ops-pill good" : "ops-pill"}>{label}</span>;
}

// ============================================================
// Staff Card Actions (⋯ menu)
// ============================================================

function StaffCardActions({ member }: { member: StaffMember }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Don't show actions for OWNER
  if (member.role === "OWNER") return null;

  return (
    <div data-dialog-host className="ops-person-action relative" onKeyDown={event => { if (event.key === "Escape") { setMenuOpen(false); event.currentTarget.querySelector("button")?.focus(); } }}>
      <button
        aria-label={"Aksi staf " + member.name} aria-expanded={menuOpen}
        onClick={() => setMenuOpen(!menuOpen)}
        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300"
      >
        <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z" />
        </svg>
      </button>

      {menuOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
          <div className="absolute right-0 top-8 z-40 min-w-[140px] rounded-xl border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-800">
            <button
              onClick={() => { setMenuOpen(false); setEditOpen(true); }}
              className="flex w-full items-center gap-2 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125" />
              </svg>
              Edit Staf
            </button>
            <button
              onClick={() => { setMenuOpen(false); setDeleteOpen(true); }}
              className="flex w-full items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
              </svg>
              Hapus Staf
            </button>
          </div>
        </>
      )}

      {editOpen && <EditStaffModal member={member} onClose={() => setEditOpen(false)} />}
      {deleteOpen && <DeleteStaffDialog member={member} onClose={() => setDeleteOpen(false)} />}
    </div>
  );
}

// ============================================================
// Edit Staff Modal (rename)
// ============================================================

function EditStaffModal({ member, onClose }: { member: StaffMember; onClose: () => void }) {
  const [name, setName] = useState(member.name);
  const [email, setEmail] = useState(member.email);
  const [role, setRole] = useState(member.role);
  const [password, setPassword] = useState("");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const fd = new FormData();
    fd.set("name", name);
    fd.set("email", email);
    fd.set("role", role);
    if (password) fd.set("password", password);

    startTransition(async () => {
      const result = await updateStaffAction(member.id, fd);
      if (result.success) {
        setSuccess(true);
        setTimeout(() => onClose(), 300);
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <OperationsDialog label="Edit Staf" onClose={onClose}>
      <div className="mx-4 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">Edit Staf</h3>
        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-400">
            {error}
          </div>
        )}
        {success && (
          <div className="mt-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 dark:border-green-800 dark:bg-green-950/30 dark:text-green-400">
            Berhasil diperbarui!
          </div>
        )}
        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {/* Name */}
          <div>
            <label htmlFor="edit-staff-name" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Nama</label>
            <input id="edit-staff-name"
              type="text" value={name} onChange={(e) => setName(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>

          {/* Email */}
          <div>
            <label htmlFor="edit-staff-email" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Email</label>
            <input id="edit-staff-email"
              type="email" value={email} onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>

          {/* Role */}
          <div>
            <label htmlFor="edit-staff-role" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Peran</label>
            <select id="edit-staff-role"
              value={role} onChange={(e) => setRole(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            >
              <option value="STAFF">Staf</option>
              <option value="RECEPTIONIST">Resepsionis</option>
              <option value="OWNER">Pemilik</option>
            </select>
          </div>

          {/* Password (optional reset) */}
          <div>
            <label htmlFor="edit-staff-password" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Kata sandi baru (opsional)</label>
            <input id="edit-staff-password"
              type="password" value={password} onChange={(e) => setPassword(e.target.value)}
              placeholder="Kosongkan jika tidak ingin mengubah"
              minLength={6}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
            <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">Minimal 6 karakter. Kosongkan jika tidak ingin reset password.</p>
          </div>

          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Batal
            </button>
            <button type="submit" disabled={isPending || !name || !email}
              className="ops-primary flex-1"
            >
              {isPending ? "Menyimpan..." : "Simpan"}
            </button>
          </div>
        </form>
      </div>
    </OperationsDialog>
  );
}

// ============================================================
// Delete Staff Dialog
// ============================================================

function DeleteStaffDialog({ member, onClose }: { member: StaffMember; onClose: () => void }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleDelete() {
    startTransition(async () => {
      const result = await deleteStaffAction(member.id);
      if (result.success) {
        onClose();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <OperationsDialog label="Hapus Staf?" onClose={onClose}>
      <div className="mx-4 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">Hapus Staf?</h3>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          Apakah Anda yakin ingin menghapus <strong>{member.name}</strong> ({member.email})? Semua layanan dan data terkait staf ini akan dihapus.
        </p>
        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-400">
            {error}
          </div>
        )}
        <div className="mt-5 flex gap-3">
          <button onClick={onClose}
            className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Batal
          </button>
          <button onClick={handleDelete} disabled={isPending}
            className="flex-1 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
          >
            {isPending ? "Menghapus..." : "Hapus"}
          </button>
        </div>
      </div>
    </OperationsDialog>
  );
}

// ============================================================
// Add Staff Modal (unchanged from original)
// ============================================================

function AddStaffModal({ onClose }: { onClose: () => void }) {
  const [state, formAction, isPending] = useActionState(createStaffAction, {
    success: false,
    error: null,
  } as CreateStaffResult);

  if (state.success) {
    return (
      <OperationsDialog label="Staf berhasil ditambahkan" onClose={onClose}>
        <div className="mx-4 w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
          <div className="py-4 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-green-100">
              <svg className="h-6 w-6 text-green-600" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Staf berhasil ditambahkan</h3>
            <p className="mt-1 text-sm text-slate-500">Staf baru dapat login dengan email dan password yang telah dibuat.</p>
            <button type="button" onClick={onClose}
              className="ops-primary"
            >
              Tutup
            </button>
          </div>
        </div>
      </OperationsDialog>
    );
  }

  return (
    <OperationsDialog label="Tambah Staf Baru" onClose={onClose}>
      <div className="mx-4 w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
        <div className="mb-5 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Tambah Staf Baru</h3>
          <button type="button" onClick={onClose} aria-label="Tutup formulir staf"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {state.error && (
          <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-400">
            {state.error}
          </div>
        )}

        <form action={formAction} className="space-y-4">
          <div>
            <label htmlFor="staff-name" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Nama Lengkap *</label>
            <input id="staff-name" name="name" type="text" required placeholder="Contoh: Dr. Ahmad"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label htmlFor="staff-email" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Email masuk *</label>
            <input id="staff-email" name="email" type="email" required placeholder="staf@klinik.com"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label htmlFor="staff-role" className="mb-1 block text-sm font-medium">Peran</label>
            <select id="staff-role" name="role" defaultValue="STAFF" className="w-full rounded-xl border px-4 py-3 text-sm">
              <option value="STAFF">Staf praktisi</option>
              <option value="RECEPTIONIST">Resepsionis</option>
            </select>
            <p className="mt-1 text-sm">Resepsionis dapat mencari dan menjadwalkan ulang reservasi semua praktisi di klinik.</p>
          </div>
          <div>
            <label htmlFor="staff-password" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-300">Kata sandi *</label>
            <input id="staff-password" name="password" type="password" required minLength={6} placeholder="Minimal 6 karakter"
              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-blue-500 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose}
              className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              Batal
            </button>
            <button type="submit" disabled={isPending}
              className="ops-primary flex-1"
            >
              {isPending ? "Menyimpan..." : "Tambah Staf"}
            </button>
          </div>
        </form>
      </div>
    </OperationsDialog>
  );
}

// ============================================================
// Main: StaffPageClient
// ============================================================

export function StaffPageClient({ members }: { members: StaffMember[] }) {
  const [showModal, setShowModal] = useState(false);

  return (
    <div className="nc-page ops-page">
      <header className="ops-header">
        <div><h1 className="nc-title">Tim staf</h1>
          <p>Kelola anggota, akses, dan layanan yang mereka tangani.</p></div>
        <button type="button" className="ops-primary" onClick={() => setShowModal(true)}>
          <svg width="16" height="16" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14" /></svg>
          Tambah Staf
        </button>
      </header>
      <section className="ops-sheet">
        <div className="ops-sheet-head"><h2>Direktori tim</h2><span className="ops-count">{members.length} anggota</span></div>
        <ul className="ops-directory">
          {members.map(member => (
            <li key={member.id} className="ops-person">
              <div className="ops-person-identity">
                <span className="ops-avatar" aria-hidden="true">{member.name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase()}</span>
                <div><h3>{member.name}</h3><p>{member.email}</p></div>
              </div>
              <RoleBadge role={member.role} />
              <dl className="ops-person-facts">
                <div><dt>Layanan</dt><dd>{member._count.serviceTypes}</dd></div>
                <div><dt>Reservasi</dt><dd>{member._count.bookings}</dd></div>
                <div><dt>Bergabung</dt><dd>{format(new Date(member.createdAt), "MMM yyyy", { locale: idLocale })}</dd></div>
              </dl>
              <StaffCardActions member={member} />
            </li>
          ))}
        </ul>
      </section>
      {showModal && <AddStaffModal onClose={() => setShowModal(false)} />}
    </div>
  );
}
