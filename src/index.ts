import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const { app, client } = createApp(config);

const server = app.listen(config.port, config.host, () => {
  const authStatus = client.getActiveAuthStatus();
  console.log(
    JSON.stringify({
      event: "server_started",
      host: config.host,
      port: config.port,
      publicBaseUrl: config.publicBaseUrl,
      claroDriveServerUrl: config.claroDriveServerUrl,
      readOnlyMode: config.readOnlyMode,
      connectorApiKeyConfigured: Boolean(config.connectorApiKey),
      claroSessionAuthenticated: authStatus.authenticated,
      claroSessionSource: authStatus.source,
      endpoints: {
        health: `${config.publicBaseUrl}/health`,
        openapi: `${config.publicBaseUrl}/openapi.json`,
        rest: `${config.publicBaseUrl}/api/v1`,
        mcp: `${config.publicBaseUrl}/mcp`,
      },
    })
  );

  if (!config.connectorApiKey) {
    console.warn(
      "[WARN] CONNECTOR_API_KEY is not set. Endpoints /mcp and /api/v1 are open without Bearer auth. Set CONNECTOR_API_KEY before exposing this server publicly."
    );
  }
});

function shutdown(signal: string): void {
  console.log(`[INFO] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
