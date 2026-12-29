import "dotenv/config";
import { z } from "zod";

const booleanEnv = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => v === "true" || v === "1");

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default("0.0.0.0"),
  PUBLIC_BASE_URL: z.string().url().optional(),
  CONNECTOR_API_KEY: z.string().optional().default(""),
  SESSION_SECRET: z.string().optional().default(""),
  SESSION_STORE_PATH: z.string().optional().default(""),
  CLARO_DRIVE_SERVER_URL: z
    .string()
    .url()
    .default("https://i0000.clarodrive.com"),
  CLARO_DRIVE_USERNAME: z.string().optional().default(""),
  CLARO_DRIVE_APP_PASSWORD: z.string().optional().default(""),
  ALLOW_PER_REQUEST_CREDENTIALS: booleanEnv,
  ALLOW_INSECURE_HTTP: booleanEnv,
  READ_ONLY_MODE: booleanEnv,
  CORS_ORIGIN: z.string().default("*"),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(50 * 1024 * 1024),
  MAX_DOWNLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(25 * 1024 * 1024),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
});

export interface AppConfig {
  port: number;
  host: string;
  publicBaseUrl: string;
  connectorApiKey: string;
  sessionSecret: string;
  sessionStorePath: string;
  claroDriveServerUrl: string;
  claroDriveUsername: string;
  claroDriveAppPassword: string;
  allowPerRequestCredentials: boolean;
  allowInsecureHttp: boolean;
  readOnlyMode: boolean;
  corsOrigin: string;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  maxUploadBytes: number;
  maxDownloadBytes: number;
  requestTimeoutMs: number;
}

export function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const publicBaseUrl = normalizeBaseUrl(
    parsed.PUBLIC_BASE_URL ?? `http://localhost:${parsed.PORT}`
  );

  return {
    port: parsed.PORT,
    host: parsed.HOST,
    publicBaseUrl,
    connectorApiKey: parsed.CONNECTOR_API_KEY.trim(),
    sessionSecret: parsed.SESSION_SECRET.trim(),
    sessionStorePath: parsed.SESSION_STORE_PATH.trim(),
    claroDriveServerUrl: normalizeBaseUrl(parsed.CLARO_DRIVE_SERVER_URL),
    claroDriveUsername: parsed.CLARO_DRIVE_USERNAME.trim(),
    claroDriveAppPassword: parsed.CLARO_DRIVE_APP_PASSWORD.trim(),
    allowPerRequestCredentials: parsed.ALLOW_PER_REQUEST_CREDENTIALS,
    allowInsecureHttp: parsed.ALLOW_INSECURE_HTTP,
    readOnlyMode: parsed.READ_ONLY_MODE,
    corsOrigin: parsed.CORS_ORIGIN,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: parsed.RATE_LIMIT_MAX_REQUESTS,
    maxUploadBytes: parsed.MAX_UPLOAD_BYTES,
    maxDownloadBytes: parsed.MAX_DOWNLOAD_BYTES,
    requestTimeoutMs: parsed.REQUEST_TIMEOUT_MS,
  };
}
