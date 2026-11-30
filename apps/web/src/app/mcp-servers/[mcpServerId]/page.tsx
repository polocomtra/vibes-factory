"use client";

import { useParams } from "next/navigation";

import MCPServersView from "../../../components/mcp-servers-view";

/**
 * Detail URLs are kept stable for deep links; the responsive detail panel is
 * rendered by the shared MCP server surface.
 */
export default function MCPServerDetailPage() {
  const params = useParams<{ mcpServerId: string }>();
  return <MCPServersView initialServerId={params.mcpServerId} />;
}
