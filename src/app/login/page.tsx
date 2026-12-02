"use client";

import Image from "next/image";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { loginAction } from "@/actions/auth";
import { BrandMark } from "@/components/brand-mark";
import "./login.css";

const product = process.env.NEXT_PUBLIC_APP_NAME || "NexCal";

export default function LoginPage() {
  const [state, formAction, isPending] = useActionState(loginAction, { error: null, success: false });
  const [visible, setVisible] = useState(false);
  const [email, setEmail] = useState("");
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state.error) password.current?.focus();
  }, [state]);
  return (
    <main className="nc-login">
      <header className="nc-login-head">
        <Link href="/" className="nc-brand"><BrandMark size={34} /><span>{product}</span></Link>
        <Link className="nc-login-back" href="/">Kembali ke reservasi <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 18 18 6M7 6h11v11" /></svg></Link>
      </header>
      <div className="nc-login-sheet">
        <section aria-labelledby="login-title" className="nc-login-form">
          <h1 id="login-title">Masuk ke <em>ruang kerja.</em></h1>
          <p>Gunakan akun staf atau pemilik untuk mengelola reservasi.</p>
          <form action={formAction}>
            <div>
              <label htmlFor="email">Email</label>
              <input id="email" type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
                value={email} onChange={event => setEmail(event.target.value)} readOnly={isPending}
                aria-describedby={state.error ? "login-error" : undefined} required placeholder="nama@contoh.id" />
            </div>
            <div>
              <label htmlFor="password">Kata sandi</label>
              <div className="nc-login-password">
                <input id="password" ref={password} type={visible ? "text" : "password"} name="password" autoComplete="current-password"
                  aria-describedby={state.error ? "login-error" : undefined} readOnly={isPending} required />
                <button type="button" onClick={() => setVisible(!visible)} aria-controls="password" aria-label={visible ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" />{visible && <path d="m3 3 18 18" />}
                  </svg>
                </button>
              </div>
            </div>
            {state.error && <p className="nc-login-error" role="alert" id="login-error">{state.error}</p>}
            <button type="submit" className="nc-btn nc-login-submit" disabled={isPending}>
              <span>{isPending ? "Memeriksa akun…" : "Masuk"}</span>
              {isPending ? <span className="nc-login-pending" aria-hidden="true" />
                : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" /></svg>}
            </button>
          </form>
        </section>
      </div>
      <div className="nc-login-photo"><Image src="/images/appointment-studio.webp" alt="" fill loading="eager" sizes="(max-width: 760px) 0vw, 50vw" /></div>
    </main>
  );
}
