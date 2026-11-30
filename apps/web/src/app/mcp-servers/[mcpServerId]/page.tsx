"use client";

import { useParams } from "next/navigation";

import MCPServersView from "../../../components/mcp-servers-view";

/** Render a full server detail page at a stable, addressable URL. */
export default function MCPServerDetailPage() {
  const params = useParams<{ mcpServerId: string }>();
  return <MCPServersView initialServerId={params.mcpServerId} />;
}
