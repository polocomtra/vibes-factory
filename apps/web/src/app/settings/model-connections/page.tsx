import { redirect } from "next/navigation";

export default function ModelConnectionsPage() {
    redirect("/settings?tab=model-connections");
}
