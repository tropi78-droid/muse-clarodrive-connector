export type MusePermissionLevel = "read" | "write" | "sensitive_write";

export interface ClaroCredentials {
  serverUrl: string;
  username: string;
  appPassword: string;
  source: "env" | "login_flow_v2" | "request_header";
  updatedAt: string;
}

export interface ClaroDriveStatus {
  installed: boolean;
  maintenance: boolean;
  needsDbUpgrade?: boolean;
  version: string;
  versionstring: string;
  productname: string;
  cache?: string;
  database?: string;
  serverUrl: string;
}

export interface LoginFlowV2Init {
  flowId: string;
  serverUrl: string;
  loginUrl: string;
  expiresAt: string;
}

export interface LoginFlowV2PollResult {
  status: "pending" | "authorized" | "expired";
  serverUrl?: string;
  username?: string;
  message: string;
}

export interface DriveItem {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number | null;
  contentType: string | null;
  etag: string | null;
  lastModified: string | null;
  fileId: string | null;
  permissions: string | null;
  isFavorite: boolean | null;
}

export interface StorageQuota {
  free: number | null;
  used: number | null;
  total: number | null;
  relative: number | null;
  quota: number | null;
}

export interface ClaroUserInfo {
  id: string;
  displayName: string;
  email: string | null;
  enabled: boolean;
  language: string | null;
  locale: string | null;
  quota: StorageQuota | null;
  serverUrl: string;
}

export interface DownloadedFile {
  path: string;
  name: string;
  contentType: string;
  size: number;
  etag: string | null;
  lastModified: string | null;
  encoding: "utf8" | "base64";
  content: string;
}

export interface ShareEntry {
  id: string;
  shareType: number;
  shareTypeLabel: string;
  path: string;
  itemType: string;
  url: string | null;
  token: string | null;
  permissions: number;
  expiration: string | null;
  hasPassword: boolean;
  label: string | null;
  note: string | null;
  displaynameOwner: string | null;
  displaynameFileOwner: string | null;
  stime: number | null;
}

export class ClaroDriveError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly hint?: string;

  constructor(
    message: string,
    options: { status?: number; code?: string; hint?: string } = {}
  ) {
    super(message);
    this.name = "ClaroDriveError";
    this.status = options.status ?? 500;
    this.code = options.code ?? "CLARO_DRIVE_ERROR";
    this.hint = options.hint;
  }

  toJSON(): { error: string; code: string; status: number; hint?: string } {
    return {
      error: this.message,
      code: this.code,
      status: this.status,
      ...(this.hint ? { hint: this.hint } : {}),
    };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
