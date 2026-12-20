"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const interval = 20_000;

// Poll only the visible page. A navigation or foreground mutation
// invalidates both the response in flight and the last background snapshot.
export function useDeskSync<T>(initial: T, refreshing: boolean, endpoint: string | null, sameViewer?: (a: T, b: T) => boolean, immediate = false) {
  const [snapshot, setSnapshot] = useState<{ base: T; queue: T } | null>(null);
  const [syncError, setSyncError] = useState("");
  const retry = useRef<() => void>(null);
  useEffect(() => {
    if (!endpoint || refreshing) return;
    const url = endpoint;
    let timer: number;
    let pending: AbortController | null = null;

    function pause() {
      window.clearTimeout(timer);
      pending?.abort();
      pending = null;
    }
    function disconnected() {
      pause();
      setSyncError("Koneksi terputus. Daftar akan diperbarui otomatis saat tersambung kembali.");
    }
    function schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, interval);
    }
    async function sync() {
      if (document.hidden) return pause();
      if (!navigator.onLine) return disconnected();
      if (pending) return;
      const request = new AbortController();
      pending = request;
      window.clearTimeout(timer);
      const timeout = window.setTimeout(() => request.abort(), 8_000);
      try {
        const response = await fetch(url, {
          cache: "no-store", signal: request.signal,
        });
        if (pending !== request) return;
        if (response.status === 403) {
          pause();
          window.location.replace("/admin/bookings");
          return;
        }
        if (!response.ok) throw new Error();
        const queue: T = await response.json();
        if (pending !== request) return;
        if (sameViewer && !sameViewer(initial, queue)) {
          pause();
          window.location.reload();
          return;
        }
        setSnapshot({ base: initial, queue });
        setSyncError("");
      } catch {
        if (pending === request) setSyncError("Gagal memperbarui antrean. NexCal akan mencoba lagi.");
      } finally {
        window.clearTimeout(timeout);
        if (pending === request) {
          pending = null;
          schedule();
        }
      }
    }

    retry.current = sync;
    if (!navigator.onLine) disconnected();
    else if (!document.hidden) {
      if (immediate) void sync();
      else schedule();
    }
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    window.addEventListener("online", sync);
    window.addEventListener("offline", disconnected);
    return () => {
      retry.current = null;
      pause();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", disconnected);
    };
  }, [initial, refreshing, endpoint, sameViewer, immediate]);
  const retryNow = useCallback(() => retry.current?.(), []);
  return { data: snapshot?.base === initial ? snapshot.queue : initial, syncError, retry: retryNow };
}
