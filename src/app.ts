import cors from "cors";
import express, { Express, NextFunction, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { ClaroDriveClient } from "./claro/client.js";
import { AppConfig } from "./config.js";
import { handleMcpHttpRequest } from "./mcp/server.js";
import { buildOpenApiSpec } from "./rest/openapi.js";
import { createRestRouter } from "./rest/router.js";
import {
  safeEqualString,
  SessionStore,
  validateClaroServerUrl,
} from "./security/session-store.js";
import { ClaroDriveError } from "./types.js";

export interface CreatedApp {
  app: Express;
  client: ClaroDriveClient;
  sessionStore: SessionStore;
}

export function createApp(
  config: AppConfig,
  deps: { fetchImpl?: typeof fetch } = {}
): CreatedApp {
  const sessionStore = new SessionStore({
    sessionSecret: config.sessionSecret,
    filePath: config.sessionStorePath,
  });

  if (config.claroDriveUsername && config.claroDriveAppPassword) {
    sessionStore.setCredentials({
      serverUrl: validateClaroServerUrl(
        config.claroDriveServerUrl,
        config.allowInsecureHttp
      ),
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
    fetchImpl: deps.fetchImpl,
  });

  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });

  app.use(
    cors({
      origin:
        config.corsOrigin === "*"
          ? true
          : config.corsOrigin.split(",").map((s) => s.trim()),
      credentials: false,
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "Mcp-Session-Id",
        "X-Claro-Server-Url",
        "X-Claro-Username",
        "X-Claro-App-Password",
      ],
    })
  );

  // Support base64 uploads comfortably up to configured limit (+ JSON overhead)
  const jsonBodyLimitBytes = Math.ceil(config.maxUploadBytes * 1.4) + 1024 * 1024;
  app.use(express.json({ limit: jsonBodyLimitBytes }));

  app.use(
    rateLimit({
      windowMs: config.rateLimitWindowMs,
      limit: config.rateLimitMaxRequests,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: {
        error: "Too many requests. Please retry after a short delay.",
        code: "RATE_LIMITED",
        status: 429,
      },
    })
  );

  // Public health & OpenAPI discovery endpoints
  app.get("/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: "muse-clarodrive-connector",
      version: "1.0.0",
      readOnlyMode: config.readOnlyMode,
      authRequired: Boolean(config.connectorApiKey),
      endpoints: {
        mcp: "/mcp",
        rest: "/api/v1",
        openapi: "/openapi.json",
      },
    });
  });

  app.get("/openapi.json", (_req: Request, res: Response) => {
    res.json(
      buildOpenApiSpec({
        publicBaseUrl: config.publicBaseUrl,
        readOnlyMode: config.readOnlyMode,
      })
    );
  });

  // Bearer authentication & optional per-request Claro credentials middleware
  const authMiddleware = (req: Request, res: Response, next: NextFunction): void => {
    if (config.connectorApiKey) {
      const authHeader = req.headers.authorization ?? "";
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      const provided = match?.[1]?.trim() ?? "";

      if (!provided || !safeEqualString(provided, config.connectorApiKey)) {
        res.status(401).json({
          error: "Unauthorized: valid Bearer CONNECTOR_API_KEY required.",
          code: "UNAUTHORIZED",
          status: 401,
        });
        return;
      }
    }

    if (config.allowPerRequestCredentials) {
      const username = req.header("x-claro-username")?.trim();
      const appPassword = req.header("x-claro-app-password")?.trim();
      const serverUrlRaw =
        req.header("x-claro-server-url")?.trim() || config.claroDriveServerUrl;

      if (username && appPassword) {
        try {
          req.claroCreds = {
            serverUrl: validateClaroServerUrl(
              serverUrlRaw,
              config.allowInsecureHttp
            ),
            username,
            appPassword,
            source: "request_header",
            updatedAt: new Date().toISOString(),
          };
        } catch (err) {
          if (err instanceof ClaroDriveError) {
            res.status(err.status).json(err.toJSON());
            return;
          }
          res.status(400).json({
            error: "Invalid X-Claro-Server-Url header.",
            code: "INVALID_SERVER_URL",
            status: 400,
          });
          return;
        }
      }
    }

    next();
  };

  app.use("/api/v1", authMiddleware, createRestRouter({
    client,
    readOnlyMode: config.readOnlyMode,
  }));

  app.all("/mcp", authMiddleware, async (req: Request, res: Response) => {
    await handleMcpHttpRequest(req, res, {
      client,
      readOnlyMode: config.readOnlyMode,
      overrideCreds: req.claroCreds,
    });
  });

  // 404 fallback
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: `Route not found: ${req.method} ${req.path}`,
      code: "ROUTE_NOT_FOUND",
      status: 404,
      hint: "See /health or /openapi.json for available endpoints.",
    });
  });

  // Global error handler (never leaks secrets or stack traces)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ClaroDriveError) {
      res.status(err.status).json(err.toJSON());
      return;
    }
    const syntaxErr = err as { status?: number; type?: string };
    if (syntaxErr?.type === "entity.parse.failed" || syntaxErr?.status === 400) {
      res.status(400).json({
        error: "Malformed JSON request body.",
        code: "INVALID_JSON",
        status: 400,
      });
      return;
    }
    if (syntaxErr?.type === "entity.too.large" || syntaxErr?.status === 413) {
      res.status(413).json({
        error: "Request body exceeds maximum allowed upload size.",
        code: "PAYLOAD_TOO_LARGE",
        status: 413,
      });
      return;
    }
    res.status(500).json({
      error: "Internal server error.",
      code: "INTERNAL_ERROR",
      status: 500,
    });
  });

  return { app, client, sessionStore };
}
