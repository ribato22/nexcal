"use client";

import Image from "next/image";
import Link from "next/link";
import { useActionState, useState } from "react";
import { loginAction } from "@/actions/auth";
import { BrandMark } from "@/components/brand-mark";
import "./login.css";

const product = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";

export default function LoginPage() {
  const [state, formAction, isPending] = useActionState(loginAction, { error: null, success: false });
  const [visible, setVisible] = useState(false);
  return (
    <main className="nc-login">
      <div className="nc-login-sheet">
        <Link href="/" className="nc-brand"><BrandMark size={38} /><span>{product}</span></Link>
        <section aria-labelledby="login-title" className="nc-login-form">
          <h1 id="login-title">Masuk ke <em>ruang kerja.</em></h1>
          <p>Gunakan akun staf atau pemilik untuk mengelola reservasi.</p>
          <form action={formAction}>
            <div>
              <label htmlFor="email">Email</label>
              <input id="email" type="email" name="email" autoComplete="username" required placeholder="nama@contoh.id" />
            </div>
            <div>
              <label htmlFor="password">Kata sandi</label>
              <div className="nc-login-password">
                <input id="password" type={visible ? "text" : "password"} name="password" autoComplete="current-password" required />
                <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"} aria-pressed={visible}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" />{visible && <path d="m3 3 18 18" />}
                  </svg>
                </button>
              </div>
            </div>
            {state.error && <p className="nc-login-error" role="alert">{state.error}</p>}
            <button type="submit" className="nc-btn" disabled={isPending}>{isPending ? "Memeriksa akun…" : "Masuk"}</button>
          </form>
        </section>
        <Link className="nc-login-back" href="/"><span aria-hidden="true">←</span> Kembali ke reservasi</Link>
      </div>
      <div className="nc-login-photo"><Image src="/images/appointment-studio.webp" alt="" fill loading="eager" sizes="(max-width: 760px) 0vw, 50vw" /></div>
    </main>
  );
}
