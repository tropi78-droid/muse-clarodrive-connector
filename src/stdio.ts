#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ClaroDriveClient } from "./claro/client.js";
import { loadConfig } from "./config.js";
import { createClaroMcpServer } from "./mcp/server.js";
import { SessionStore } from "./security/session-store.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const sessionStore = new SessionStore({
    sessionSecret: config.sessionSecret,
    filePath: config.sessionStorePath,
  });

  if (config.claroDriveUsername && config.claroDriveAppPassword) {
    sessionStore.setCredentials({
      serverUrl: config.claroDriveServerUrl,
      username: config.claroDriveUsername,
      appPassword: config.claroDriveAppPassword,
      source: "env",
      updatedAt: new Date().toISOString(),
    });
  }

  const client = new ClaroDriveClient({
    defaultServerUrl: config.claroDriveServerUrl,
    sessionStore,
    allowInsecureHttp: config.allowInsecureHttp,
    timeoutMs: config.requestTimeoutMs,
    maxUploadBytes: config.maxUploadBytes,
    maxDownloadBytes: config.maxDownloadBytes,
  });

  const server = createClaroMcpServer({
    client,
    readOnlyMode: config.readOnlyMode,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Failed to start Claro drive MCP stdio server:", err instanceof Error ? err.message : err);
  process.exit(1);
});
