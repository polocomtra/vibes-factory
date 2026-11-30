"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Eye, LoaderCircle } from "lucide-react";

import { useTheme } from "../../../components/app-shell";
import { PrimaryTextInput } from "../../../components/primary-text-field";
import { hasSupabaseConfig, supabase } from "../../../lib/supabase";

export default function PasswordRecoveryPage() {
  useTheme();
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function updatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password !== confirmPassword) { setError("Passwords do not match."); return; }
    if (!supabase || !hasSupabaseConfig) { setError("Password recovery is unavailable because Supabase is not configured."); return; }
    setBusy(true);
    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) { setError(updateError.message); setBusy(false); return; }
    router.replace("/");
  }

  return <main className="login-page"><section className="login-shell recovery-shell"><div className="login-brand"><span>Build. Orchestrate. Deploy.</span></div><div className="login-layout"><div className="login-card recovery-card"><p className="eyebrow">Account recovery</p><h1>Choose a new password</h1><p className="muted">Use at least 6 characters. Your password is managed securely by Supabase Auth.</p><form className="login-form" onSubmit={(event) => void updatePassword(event)}><label htmlFor="new-password">New password</label><div className="login-password-field"><PrimaryTextInput id="new-password" type={visible ? "text" : "password"} autoComplete="new-password" minLength={6} value={password} onChange={(event) => setPassword(event.target.value)} required disabled={busy} /><button className="icon-button login-password-toggle" type="button" aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} onClick={() => setVisible((value) => !value)}><Eye size={17} aria-hidden="true" /></button></div><label htmlFor="confirm-password">Confirm new password</label><PrimaryTextInput id="confirm-password" type={visible ? "text" : "password"} autoComplete="new-password" minLength={6} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required disabled={busy} />{error ? <p className="form-error" role="alert">{error}</p> : null}<button className="button primary-button login-button" type="submit" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{busy ? "Updating password…" : "Update password"}</button></form><button className="login-mode-toggle" type="button" onClick={() => router.replace("/login")}>Back to sign in</button></div></div></section></main>;
}
