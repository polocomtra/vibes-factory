"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { hasSupabaseConfig, supabase } from "../../../lib/supabase";

export default function AuthCallbackPage() {
  const router = useRouter();

  useEffect(() => {
    if (!supabase || !hasSupabaseConfig) return;
    const destination = new URLSearchParams(window.location.search).get("type") === "recovery" ? "/auth/recovery" : "/";
    void supabase.auth.getSession().then(({ data }) => {
      router.replace(destination === "/auth/recovery" && data.session ? destination : destination === "/" ? "/" : "/login");
    });
  }, [router]);

  return <main className="callback-page"><p>Completing authentication…</p></main>;
}
