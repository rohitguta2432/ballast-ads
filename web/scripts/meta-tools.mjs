// Print the tools (and input schemas) Meta's Ads MCP server exposes to your account.
// Usage: META_ACCESS_TOKEN=... pnpm meta:tools
import { createMCPClient } from "@ai-sdk/mcp";

const token = process.env.META_ACCESS_TOKEN;
if (!token) {
  console.error("Set META_ACCESS_TOKEN (a user or Employee system-user token with ads_mcp_management).");
  process.exit(1);
}

const client = await createMCPClient({
  transport: {
    type: "http",
    url: process.env.META_MCP_URL ?? "https://mcp.facebook.com/ads",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
  },
  clientName: "ballast",
});

try {
  const { tools } = await client.listTools();
  for (const t of tools) {
    console.log(`\n# ${t.name}\n${t.description ?? ""}`);
    console.log(JSON.stringify(t.inputSchema, null, 2));
  }
  console.log(`\n${tools.length} tools`);
} finally {
  await client.close();
}
