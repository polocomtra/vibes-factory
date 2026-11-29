"use client";

import { useRouter } from "next/navigation";
import { AppShell } from "../../../components/app-shell";
import { AgentCreateDialog } from "../../../components/agent-create-dialog";

/** Preserve the legacy URL while presenting the canonical creation dialog. */
export default function NewAgentPage() {
  const router = useRouter();
  return <AppShell><AgentCreateDialog open onClose={() => router.push("/agents")} /></AppShell>;
}
