import {
  ClaroCredentials,
  ClaroDriveError,
  ClaroDriveStatus,
  ClaroUserInfo,
  DownloadedFile,
  DriveItem,
  isRecord,
  LoginFlowV2Init,
  LoginFlowV2PollResult,
  ShareEntry,
  StorageQuota,
} from "../types.js";
import { SessionStore, validateClaroServerUrl } from "../security/session-store.js";
import { getDisplayName, parseMultistatusXml } from "./webdav-parser.js";

const PROPFIND_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>
    <d:getlastmodified/>
    <d:getetag/>
    <d:getcontenttype/>
    <d:resourcetype/>
    <d:getcontentlength/>
    <oc:fileid/>
    <oc:permissions/>
    <oc:size/>
    <oc:favorite/>
  </d:prop>
</d:propfind>`;

const SHARE_TYPE_LABELS: Record<number, string> = {
  0: "user",
  1: "group",
  3: "public_link",
  4: "email",
  6: "federated_cloud_share",
  7: "circle",
  10: "talk_conversation",
};

const TEXT_MIME_PREFIXES = [
  "text/",
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/javascript",
  "application/typescript",
  "application/csv",
  "application/sql",
  "application/xhtml+xml",
  "application/svg+xml",
  "image/svg+xml",
];

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function normalizeDrivePath(rawPath: string | undefined): string {
  const input = (rawPath ?? "/").trim();
  if (!input || input === "/") {
    return "/";
  }
  if (input.includes("\0")) {
    throw new ClaroDriveError("Path contains invalid null byte.", {
      status: 400,
      code: "INVALID_PATH",
    });
  }

  const normalizedSlashes = input.replace(/\\/g, "/");
  const segments = normalizedSlashes.split("/").filter((s) => s.length > 0);
  const resolved: string[] = [];

  for (const seg of segments) {
    if (seg === ".") {
      continue;
    }
    if (seg === "..") {
      throw new ClaroDriveError(
        "Path traversal ('..') is not allowed in Claro drive paths.",
        {
          status: 400,
          code: "PATH_TRAVERSAL_DENIED",
        }
      );
    }
    resolved.push(seg);
  }

  return resolved.length === 0 ? "/" : `/${resolved.join("/")}`;
}

export function encodeWebDavPath(relativePath: string): string {
  const normalized = normalizeDrivePath(relativePath);
  if (normalized === "/") {
    return "/";
  }
  return `/${normalized
    .slice(1)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}`;
}

export function isLikelyTextContentType(contentType: string, path: string): boolean {
  const lowerMime = contentType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (TEXT_MIME_PREFIXES.some((prefix) => lowerMime.startsWith(prefix))) {
    return true;
  }
  const lowerPath = path.toLowerCase();
  return /\.(txt|md|markdown|json|jsonl|csv|tsv|xml|yaml|yml|toml|ini|log|html|htm|css|js|ts|tsx|jsx|py|sh|sql|env|csv)$/.test(
    lowerPath
  );
}

function parseQuota(rawQuota: unknown): StorageQuota | null {
  if (!isRecord(rawQuota)) {
    return null;
  }
  const numOrNull = (val: unknown): number | null =>
    typeof val === "number" && Number.isFinite(val) ? val : null;

  return {
    free: numOrNull(rawQuota["free"]),
    used: numOrNull(rawQuota["used"]),
    total: numOrNull(rawQuota["total"]),
    relative: numOrNull(rawQuota["relative"]),
    quota: numOrNull(rawQuota["quota"]),
  };
}

function parseShare(raw: Record<string, unknown>): ShareEntry {
  const shareType =
    typeof raw["share_type"] === "number" ? raw["share_type"] : Number(raw["share_type"] ?? -1);
  const password = raw["password"];
  return {
    id: String(raw["id"] ?? ""),
    shareType,
    shareTypeLabel: SHARE_TYPE_LABELS[shareType] ?? `type_${shareType}`,
    path: String(raw["path"] ?? "/"),
    itemType: String(raw["item_type"] ?? "file"),
    url: typeof raw["url"] === "string" && raw["url"].length > 0 ? raw["url"] : null,
    token: typeof raw["token"] === "string" && raw["token"].length > 0 ? raw["token"] : null,
    permissions:
      typeof raw["permissions"] === "number"
        ? raw["permissions"]
        : Number(raw["permissions"] ?? 1),
    expiration:
      typeof raw["expiration"] === "string" && raw["expiration"].length > 0
        ? raw["expiration"]
        : null,
    hasPassword: Boolean(password),
    label: typeof raw["label"] === "string" && raw["label"].length > 0 ? raw["label"] : null,
    note: typeof raw["note"] === "string" && raw["note"].length > 0 ? raw["note"] : null,
    displaynameOwner:
      typeof raw["displayname_owner"] === "string" ? raw["displayname_owner"] : null,
    displaynameFileOwner:
      typeof raw["displayname_file_owner"] === "string" ? raw["displayname_file_owner"] : null,
    stime: typeof raw["stime"] === "number" ? raw["stime"] : null,
  };
}

export interface ClaroDriveClientOptions {
  defaultServerUrl: string;
  sessionStore: SessionStore;
  allowInsecureHttp?: boolean;
  timeoutMs?: number;
  maxUploadBytes?: number;
  maxDownloadBytes?: number;
  fetchImpl?: typeof fetch;
}

export class ClaroDriveClient {
  private readonly defaultServerUrl: string;
  private readonly sessionStore: SessionStore;
  private readonly allowInsecureHttp: boolean;
  private readonly timeoutMs: number;
  private readonly maxUploadBytes: number;
  private readonly maxDownloadBytes: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ClaroDriveClientOptions) {
    this.defaultServerUrl = validateClaroServerUrl(
      options.defaultServerUrl,
      options.allowInsecureHttp ?? false
    );
    this.sessionStore = options.sessionStore;
    this.allowInsecureHttp = options.allowInsecureHttp ?? false;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxUploadBytes = options.maxUploadBytes ?? 50 * 1024 * 1024;
    this.maxDownloadBytes = options.maxDownloadBytes ?? 25 * 1024 * 1024;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public getDefaultServerUrl(): string {
    return this.defaultServerUrl;
  }

  public getActiveAuthStatus(): {
    authenticated: boolean;
    source: string | null;
    serverUrl: string;
    username: string | null;
    persisted: boolean;
  } {
    const creds = this.sessionStore.getCredentials();
    if (!creds) {
      return {
        authenticated: false,
        source: null,
        serverUrl: this.defaultServerUrl,
        username: null,
        persisted: this.sessionStore.isPersisted(),
      };
    }
    return {
      authenticated: true,
      source: creds.source,
      serverUrl: creds.serverUrl,
      username: creds.username,
      persisted: this.sessionStore.isPersisted(),
    };
  }

  public async checkStatus(serverUrlOverride?: string): Promise<ClaroDriveStatus> {
    const serverUrl = serverUrlOverride
      ? validateClaroServerUrl(serverUrlOverride, this.allowInsecureHttp)
      : this.sessionStore.getCredentials()?.serverUrl ?? this.defaultServerUrl;

    const response = await this.doFetch(`${serverUrl}/status.php`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw new ClaroDriveError(
        `Failed to read Claro drive status (HTTP ${response.status}).`,
        {
          status: 502,
          code: "STATUS_CHECK_FAILED",
          hint: "Verify CLARO_DRIVE_SERVER_URL points to a valid Claro drive Nextcloud node (e.g. https://i0000.clarodrive.com).",
        }
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    return {
      installed: Boolean(data["installed"]),
      maintenance: Boolean(data["maintenance"]),
      needsDbUpgrade:
        typeof data["needsDbUpgrade"] === "boolean"
          ? data["needsDbUpgrade"]
          : undefined,
      version: String(data["version"] ?? ""),
      versionstring: String(data["versionstring"] ?? ""),
      productname: String(data["productname"] ?? "Claro drive"),
      cache: typeof data["cache"] === "string" ? data["cache"] : undefined,
      database: typeof data["database"] === "string" ? data["database"] : undefined,
      serverUrl,
    };
  }

  /**
   * Inicia el flujo oficial Nextcloud Login Flow v2 (sin pedir la contraseña maestra).
   */
  public async startLoginFlowV2(serverUrlOverride?: string): Promise<LoginFlowV2Init> {
    const serverUrl = serverUrlOverride
      ? validateClaroServerUrl(serverUrlOverride, this.allowInsecureHttp)
      : this.defaultServerUrl;

    const response = await this.doFetch(`${serverUrl}/index.php/login/v2`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "User-Agent": "Muse-ClaroDrive-Connector/1.0",
      },
    });

    if (!response.ok) {
      throw new ClaroDriveError(
        `Claro drive Login Flow v2 initialization failed (HTTP ${response.status}).`,
        {
          status: response.status === 404 ? 404 : 502,
          code: "LOGIN_FLOW_INIT_FAILED",
          hint: "Check that the Claro drive node URL supports /index.php/login/v2.",
        }
      );
    }

    const body = (await response.json()) as Record<string, unknown>;
    const poll = isRecord(body["poll"]) ? body["poll"] : null;
    const pollToken = typeof poll?.["token"] === "string" ? poll["token"] : "";
    const pollEndpointRaw =
      typeof poll?.["endpoint"] === "string" ? poll["endpoint"] : "";
    const loginUrl = typeof body["login"] === "string" ? body["login"] : "";

    if (!pollToken || !pollEndpointRaw || !loginUrl) {
      throw new ClaroDriveError(
        "Unexpected Login Flow v2 response from Claro drive.",
        { status: 502, code: "LOGIN_FLOW_INVALID_RESPONSE" }
      );
    }

    // Validate returned poll endpoint and login URL to avoid SSRF redirects
    const pollEndpoint = validateClaroServerUrl(
      pollEndpointRaw,
      this.allowInsecureHttp
    );
    validateClaroServerUrl(loginUrl, this.allowInsecureHttp);

    const flow = this.sessionStore.createPendingFlow({
      serverUrl,
      pollEndpoint,
      pollToken,
      loginUrl,
    });

    return {
      flowId: flow.flowId,
      serverUrl: flow.serverUrl,
      loginUrl: flow.loginUrl,
      expiresAt: new Date(flow.expiresAt).toISOString(),
    };
  }

  /**
   * Consulta el estado del flujo Nextcloud Login Flow v2.
   * Si el usuario ya autorizó en el navegador, guarda la App Password cifrada en SessionStore.
   */
  public async pollLoginFlowV2(flowId: string): Promise<LoginFlowV2PollResult> {
    const flow = this.sessionStore.getPendingFlow(flowId);
    if (!flow) {
      return {
        status: "expired",
        message: "Login flow not found or expired. Start a new Login Flow v2 session.",
      };
    }

    const response = await this.doFetch(flow.pollEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ token: flow.pollToken }).toString(),
    });

    if (response.status === 404) {
      return {
        status: "pending",
        serverUrl: flow.serverUrl,
        message: "Waiting for user authorization in Claro drive browser window.",
      };
    }

    if (!response.ok) {
      throw new ClaroDriveError(
        `Login Flow v2 poll failed (HTTP ${response.status}).`,
        { status: 502, code: "LOGIN_FLOW_POLL_FAILED" }
      );
    }

    const data = (await response.json()) as Record<string, unknown>;
    const serverRaw = typeof data["server"] === "string" ? data["server"] : flow.serverUrl;
    const loginName = typeof data["loginName"] === "string" ? data["loginName"] : "";
    const appPassword = typeof data["appPassword"] === "string" ? data["appPassword"] : "";

    if (!loginName || !appPassword) {
      throw new ClaroDriveError(
        "Claro drive returned incomplete credentials from Login Flow v2.",
        { status: 502, code: "LOGIN_FLOW_INCOMPLETE_CREDENTIALS" }
      );
    }

    const verifiedServerUrl = validateClaroServerUrl(
      serverRaw,
      this.allowInsecureHttp
    );

    this.sessionStore.setCredentials({
      serverUrl: verifiedServerUrl,
      username: loginName,
      appPassword,
      source: "login_flow_v2",
      updatedAt: new Date().toISOString(),
    });
    this.sessionStore.deletePendingFlow(flowId);

    return {
      status: "authorized",
      serverUrl: verifiedServerUrl,
      username: loginName,
      message: "Claro drive account connected using a Nextcloud App Password.",
    };
  }

  public logout(): void {
    this.sessionStore.clearCredentials();
  }

  public async getCapabilities(overrideCreds?: ClaroCredentials): Promise<Record<string, unknown>> {
    const creds = this.resolveCredentials(overrideCreds);
    const data = await this.ocsRequest(
      creds,
      "GET",
      "/ocs/v2.php/cloud/capabilities?format=json"
    );
    return isRecord(data) ? data : {};
  }

  public async getUserInfo(overrideCreds?: ClaroCredentials): Promise<ClaroUserInfo> {
    const creds = this.resolveCredentials(overrideCreds);
    const data = await this.ocsRequest(
      creds,
      "GET",
      "/ocs/v2.php/cloud/user?format=json"
    );
    if (!isRecord(data)) {
      throw new ClaroDriveError("Unexpected user profile payload from Claro drive.", {
        status: 502,
        code: "INVALID_USER_RESPONSE",
      });
    }

    return {
      id: String(data["id"] ?? creds.username),
      displayName: String(
        data["display-name"] ?? data["displayname"] ?? creds.username
      ),
      email: typeof data["email"] === "string" && data["email"] ? data["email"] : null,
      enabled: data["enabled"] !== false,
      language: typeof data["language"] === "string" ? data["language"] : null,
      locale: typeof data["locale"] === "string" ? data["locale"] : null,
      quota: parseQuota(data["quota"]),
      serverUrl: creds.serverUrl,
    };
  }

  public async listDirectory(
    dirPath = "/",
    depth: 0 | 1 = 1,
    overrideCreds?: ClaroCredentials
  ): Promise<DriveItem[]> {
    const creds = this.resolveCredentials(overrideCreds);
    const normalizedPath = normalizeDrivePath(dirPath);
    const encodedPath = encodeWebDavPath(normalizedPath);
    const url = `${creds.serverUrl}/remote.php/webdav${encodedPath}`;

    const response = await this.doFetch(url, {
      method: "PROPFIND",
      headers: {
        ...this.authHeaders(creds),
        Depth: String(depth),
        "Content-Type": "application/xml; charset=utf-8",
      },
      body: PROPFIND_BODY,
    });

    await this.ensureWebDavOk(response, normalizedPath, [207, 200]);
    const xml = await response.text();
    const items = parseMultistatusXml(xml, "/remote.php/webdav");

    if (depth === 0) {
      return items;
    }

    // Filter out the directory itself when listing its children
    return items
      .filter((item) => item.path !== normalizedPath)
      .sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) {
          return a.isDirectory ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });
  }

  public async getFileInfo(
    itemPath: string,
    overrideCreds?: ClaroCredentials
  ): Promise<DriveItem> {
    const normalizedPath = normalizeDrivePath(itemPath);
    const items = await this.listDirectory(normalizedPath, 0, overrideCreds);
    const found = items[0];
    if (!found) {
      throw new ClaroDriveError(`Item not found: ${normalizedPath}`, {
        status: 404,
        code: "NOT_FOUND",
      });
    }
    return found;
  }

  /**
   * Busca archivos/carpetas por nombre.
   * Intenta primero Nextcloud WebDAV SEARCH REPORT (/remote.php/dav/) y si no está disponible
   * (p.ej. HTTP 503 observado en nodos Claro drive), realiza un recorrido BFS acotado sobre WebDAV.
   */
  public async searchFiles(
    query: string,
    options: {
      scopePath?: string;
      maxResults?: number;
      maxFoldersScanned?: number;
      maxDepth?: number;
      overrideCreds?: ClaroCredentials;
    } = {}
  ): Promise<{ strategy: "webdav_search" | "recursive_propfind"; items: DriveItem[]; truncated: boolean }> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      throw new ClaroDriveError("Search query cannot be empty.", {
        status: 400,
        code: "INVALID_QUERY",
      });
    }

    const creds = this.resolveCredentials(options.overrideCreds);
    const scopePath = normalizeDrivePath(options.scopePath ?? "/");
    const maxResults = Math.min(Math.max(options.maxResults ?? 25, 1), 100);
    const maxFoldersScanned = Math.min(
      Math.max(options.maxFoldersScanned ?? 20, 1),
      50
    );
    const maxDepth = Math.min(Math.max(options.maxDepth ?? 3, 1), 6);

    // Attempt native Nextcloud WebDAV SEARCH first
    const nativeItems = await this.tryNativeWebDavSearch(
      creds,
      trimmedQuery,
      scopePath,
      maxResults
    );
    if (nativeItems !== null) {
      return {
        strategy: "webdav_search",
        items: nativeItems.slice(0, maxResults),
        truncated: nativeItems.length >= maxResults,
      };
    }

    // Fallback: bounded BFS recursive PROPFIND on /remote.php/webdav/
    const needle = trimmedQuery.toLowerCase();
    const queue: Array<{ path: string; depth: number }> = [
      { path: scopePath, depth: 0 },
    ];
    const matches: DriveItem[] = [];
    let scannedFolders = 0;
    let truncated = false;

    while (queue.length > 0) {
      if (matches.length >= maxResults || scannedFolders >= maxFoldersScanned) {
        truncated = true;
        break;
      }

      const current = queue.shift()!;
      scannedFolders += 1;

      let children: DriveItem[];
      try {
        children = await this.listDirectory(current.path, 1, creds);
      } catch (err) {
        if (scannedFolders === 1) {
          throw err;
        }
        continue;
      }

      for (const item of children) {
        if (item.name.toLowerCase().includes(needle)) {
          matches.push(item);
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
        }
        if (item.isDirectory && current.depth + 1 < maxDepth) {
          queue.push({ path: item.path, depth: current.depth + 1 });
        }
      }
    }

    return {
      strategy: "recursive_propfind",
      items: matches,
      truncated,
    };
  }

  public async downloadFile(
    filePath: string,
    options: {
      forceEncoding?: "utf8" | "base64";
      maxBytes?: number;
      overrideCreds?: ClaroCredentials;
    } = {}
  ): Promise<DownloadedFile> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const normalizedPath = normalizeDrivePath(filePath);
    if (normalizedPath === "/") {
      throw new ClaroDriveError("Cannot download root directory as a file.", {
        status: 400,
        code: "IS_DIRECTORY",
      });
    }

    const maxBytes = Math.min(
      options.maxBytes ?? this.maxDownloadBytes,
      this.maxDownloadBytes
    );
    const url = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(normalizedPath)}`;

    const response = await this.doFetch(url, {
      method: "GET",
      headers: this.authHeaders(creds),
    });

    await this.ensureWebDavOk(response, normalizedPath, [200]);

    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredSize = Number(contentLengthHeader);
      if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw new ClaroDriveError(
          `File size (${declaredSize} bytes) exceeds download limit (${maxBytes} bytes).`,
          {
            status: 413,
            code: "FILE_TOO_LARGE",
            hint: "Download smaller files or increase MAX_DOWNLOAD_BYTES.",
          }
        );
      }
    }

    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength > maxBytes) {
      throw new ClaroDriveError(
        `File size (${arrayBuffer.byteLength} bytes) exceeds download limit (${maxBytes} bytes).`,
        {
          status: 413,
          code: "FILE_TOO_LARGE",
        }
      );
    }

    const buffer = Buffer.from(arrayBuffer);
    const contentType =
      response.headers.get("content-type") ?? "application/octet-stream";
    const encoding: "utf8" | "base64" =
      options.forceEncoding ??
      (isLikelyTextContentType(contentType, normalizedPath) ? "utf8" : "base64");

    return {
      path: normalizedPath,
      name: getDisplayName(normalizedPath),
      contentType,
      size: buffer.byteLength,
      etag: response.headers.get("etag")?.replace(/^"+|"+$/g, "") ?? null,
      lastModified: response.headers.get("last-modified"),
      encoding,
      content: encoding === "utf8" ? buffer.toString("utf8") : buffer.toString("base64"),
    };
  }

  public async uploadFile(
    filePath: string,
    content: string | Buffer,
    options: {
      encoding?: "utf8" | "base64";
      contentType?: string;
      overwrite?: boolean;
      overrideCreds?: ClaroCredentials;
    } = {}
  ): Promise<{ path: string; size: number; etag: string | null; created: boolean }> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const normalizedPath = normalizeDrivePath(filePath);
    if (normalizedPath === "/") {
      throw new ClaroDriveError("Provide a file path including the filename.", {
        status: 400,
        code: "INVALID_FILE_PATH",
      });
    }

    const buffer =
      typeof content === "string"
        ? Buffer.from(content, options.encoding ?? "utf8")
        : content;

    if (buffer.byteLength > this.maxUploadBytes) {
      throw new ClaroDriveError(
        `Payload size (${buffer.byteLength} bytes) exceeds MAX_UPLOAD_BYTES (${this.maxUploadBytes}).`,
        {
          status: 413,
          code: "UPLOAD_TOO_LARGE",
        }
      );
    }

    const url = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(normalizedPath)}`;
    const headers: Record<string, string> = {
      ...this.authHeaders(creds),
      "Content-Type":
        options.contentType ??
        (options.encoding === "base64"
          ? "application/octet-stream"
          : "text/plain; charset=utf-8"),
    };

    if (!options.overwrite) {
      headers["If-None-Match"] = "*";
    }

    const response = await this.doFetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(buffer),
    });

    if (response.status === 412) {
      throw new ClaroDriveError(
        `A file already exists at ${normalizedPath}. Set overwrite=true to replace it.`,
        {
          status: 409,
          code: "FILE_ALREADY_EXISTS",
          hint: "Confirm with the user before setting overwrite=true.",
        }
      );
    }

    await this.ensureWebDavOk(response, normalizedPath, [200, 201, 204]);

    return {
      path: normalizedPath,
      size: buffer.byteLength,
      etag: response.headers.get("etag")?.replace(/^"+|"+$/g, "") ?? null,
      created: response.status === 201,
    };
  }

  public async createFolder(
    folderPath: string,
    options: { recursive?: boolean; overrideCreds?: ClaroCredentials } = {}
  ): Promise<{ path: string; created: boolean }> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const normalizedPath = normalizeDrivePath(folderPath);
    if (normalizedPath === "/") {
      return { path: "/", created: false };
    }

    const recursive = options.recursive ?? true;
    const segments = normalizedPath.slice(1).split("/");
    let currentPath = "";
    let createdAny = false;

    const targets = recursive
      ? segments.map((seg) => {
          currentPath += `/${seg}`;
          return currentPath;
        })
      : [normalizedPath];

    for (const target of targets) {
      const url = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(target)}`;
      const response = await this.doFetch(url, {
        method: "MKCOL",
        headers: this.authHeaders(creds),
      });

      if (response.status === 201) {
        createdAny = true;
        continue;
      }
      if (response.status === 405 && recursive) {
        // Folder already exists in recursive mode
        continue;
      }
      await this.ensureWebDavOk(response, target, [201]);
    }

    return { path: normalizedPath, created: createdAny };
  }

  public async moveItem(
    sourcePath: string,
    destinationPath: string,
    options: { overwrite?: boolean; overrideCreds?: ClaroCredentials } = {}
  ): Promise<{ sourcePath: string; destinationPath: string; overwritten: boolean }> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const src = normalizeDrivePath(sourcePath);
    const dst = normalizeDrivePath(destinationPath);
    if (src === "/" || dst === "/") {
      throw new ClaroDriveError("Cannot move the root directory.", {
        status: 400,
        code: "INVALID_MOVE",
      });
    }

    const srcUrl = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(src)}`;
    const dstUrl = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(dst)}`;

    const response = await this.doFetch(srcUrl, {
      method: "MOVE",
      headers: {
        ...this.authHeaders(creds),
        Destination: dstUrl,
        Overwrite: options.overwrite ? "T" : "F",
      },
    });

    if (response.status === 412) {
      throw new ClaroDriveError(
        `Destination already exists: ${dst}. Set overwrite=true to replace it.`,
        {
          status: 409,
          code: "DESTINATION_EXISTS",
        }
      );
    }

    await this.ensureWebDavOk(response, src, [201, 204]);
    return {
      sourcePath: src,
      destinationPath: dst,
      overwritten: response.status === 204,
    };
  }

  public async copyItem(
    sourcePath: string,
    destinationPath: string,
    options: { overwrite?: boolean; overrideCreds?: ClaroCredentials } = {}
  ): Promise<{ sourcePath: string; destinationPath: string; overwritten: boolean }> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const src = normalizeDrivePath(sourcePath);
    const dst = normalizeDrivePath(destinationPath);
    if (src === "/" || dst === "/") {
      throw new ClaroDriveError("Cannot copy the root directory.", {
        status: 400,
        code: "INVALID_COPY",
      });
    }

    const srcUrl = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(src)}`;
    const dstUrl = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(dst)}`;

    const response = await this.doFetch(srcUrl, {
      method: "COPY",
      headers: {
        ...this.authHeaders(creds),
        Destination: dstUrl,
        Overwrite: options.overwrite ? "T" : "F",
      },
    });

    if (response.status === 412) {
      throw new ClaroDriveError(
        `Destination already exists: ${dst}. Set overwrite=true to replace it.`,
        {
          status: 409,
          code: "DESTINATION_EXISTS",
        }
      );
    }

    await this.ensureWebDavOk(response, src, [201, 204]);
    return {
      sourcePath: src,
      destinationPath: dst,
      overwritten: response.status === 204,
    };
  }

  public async deleteItem(
    itemPath: string,
    overrideCreds?: ClaroCredentials
  ): Promise<{ path: string; deleted: boolean }> {
    const creds = this.resolveCredentials(overrideCreds);
    const normalizedPath = normalizeDrivePath(itemPath);
    if (normalizedPath === "/") {
      throw new ClaroDriveError("Refusing to delete the root directory ('/').", {
        status: 400,
        code: "ROOT_DELETE_DENIED",
      });
    }

    const url = `${creds.serverUrl}/remote.php/webdav${encodeWebDavPath(normalizedPath)}`;
    const response = await this.doFetch(url, {
      method: "DELETE",
      headers: this.authHeaders(creds),
    });

    await this.ensureWebDavOk(response, normalizedPath, [200, 204]);
    return { path: normalizedPath, deleted: true };
  }

  public async listShares(
    itemPath?: string,
    overrideCreds?: ClaroCredentials
  ): Promise<ShareEntry[]> {
    const creds = this.resolveCredentials(overrideCreds);
    const params = new URLSearchParams({ format: "json" });
    if (itemPath) {
      params.set("path", normalizeDrivePath(itemPath));
      params.set("reshares", "true");
    }

    const data = await this.ocsRequest(
      creds,
      "GET",
      `/ocs/v2.php/apps/files_sharing/api/v1/shares?${params.toString()}`
    );
    if (!Array.isArray(data)) {
      return [];
    }
    return data
      .filter((entry): entry is Record<string, unknown> => isRecord(entry))
      .map(parseShare);
  }

  public async createPublicShare(
    itemPath: string,
    options: {
      password?: string;
      expireDate?: string;
      permissions?: number;
      label?: string;
      note?: string;
      overrideCreds?: ClaroCredentials;
    } = {}
  ): Promise<ShareEntry> {
    const creds = this.resolveCredentials(options.overrideCreds);
    const normalizedPath = normalizeDrivePath(itemPath);
    if (normalizedPath === "/") {
      throw new ClaroDriveError("Cannot create a public link for the root directory.", {
        status: 400,
        code: "INVALID_SHARE_PATH",
      });
    }

    const form = new URLSearchParams({
      path: normalizedPath,
      shareType: "3", // Public link
      permissions: String(options.permissions ?? 1), // 1 = read-only by default
    });
    if (options.password) {
      form.set("password", options.password);
    }
    if (options.expireDate) {
      form.set("expireDate", options.expireDate);
    }
    if (options.label) {
      form.set("label", options.label);
    }
    if (options.note) {
      form.set("note", options.note);
    }

    const data = await this.ocsRequest(
      creds,
      "POST",
      "/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json",
      {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      form.toString()
    );

    if (!isRecord(data)) {
      throw new ClaroDriveError("Unexpected share creation response from Claro drive.", {
        status: 502,
        code: "INVALID_SHARE_RESPONSE",
      });
    }

    return parseShare(data);
  }

  public async deleteShare(
    shareId: string,
    overrideCreds?: ClaroCredentials
  ): Promise<{ shareId: string; deleted: boolean }> {
    const creds = this.resolveCredentials(overrideCreds);
    const cleanId = shareId.trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      throw new ClaroDriveError("Invalid shareId format.", {
        status: 400,
        code: "INVALID_SHARE_ID",
      });
    }

    await this.ocsRequest(
      creds,
      "DELETE",
      `/ocs/v2.php/apps/files_sharing/api/v1/shares/${encodeURIComponent(cleanId)}?format=json`
    );

    return { shareId: cleanId, deleted: true };
  }

  private resolveCredentials(overrideCreds?: ClaroCredentials): ClaroCredentials {
    const creds = overrideCreds ?? this.sessionStore.getCredentials();
    if (!creds) {
      throw new ClaroDriveError(
        "No Claro drive session is active. Connect via Login Flow v2 or configure CLARO_DRIVE_USERNAME and CLARO_DRIVE_APP_PASSWORD.",
        {
          status: 401,
          code: "CLARO_AUTH_REQUIRED",
          hint: "Call claro_login_start (or POST /api/v1/auth/login-v2/start) to obtain a browser sign-in URL.",
        }
      );
    }
    return creds;
  }

  private authHeaders(creds: ClaroCredentials): Record<string, string> {
    const token = Buffer.from(
      `${creds.username}:${creds.appPassword}`,
      "utf8"
    ).toString("base64");
    return {
      Authorization: `Basic ${token}`,
      "User-Agent": "Muse-ClaroDrive-Connector/1.0",
    };
  }

  private async tryNativeWebDavSearch(
    creds: ClaroCredentials,
    query: string,
    scopePath: string,
    maxResults: number
  ): Promise<DriveItem[] | null> {
    const scope = scopePath === "/" ? "" : scopePath.slice(1);
    const searchBody = `<?xml version="1.0" encoding="UTF-8"?>
<d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:basicsearch>
    <d:select>
      <d:prop>
        <d:getlastmodified/>
        <d:getetag/>
        <d:getcontenttype/>
        <d:resourcetype/>
        <d:getcontentlength/>
        <oc:fileid/>
        <oc:permissions/>
        <oc:size/>
        <oc:favorite/>
      </d:prop>
    </d:select>
    <d:from>
      <d:scope>
        <d:href>/files/${escapeXml(creds.username)}${scope ? `/${escapeXml(scope)}` : ""}</d:href>
        <d:depth>infinity</d:depth>
      </d:scope>
    </d:from>
    <d:where>
      <d:like>
        <d:prop><d:displayname/></d:prop>
        <d:literal>%${escapeXml(query)}%</d:literal>
      </d:like>
    </d:where>
    <d:limit>
      <d:nresults>${maxResults}</d:nresults>
    </d:limit>
  </d:basicsearch>
</d:searchrequest>`;

    try {
      const response = await this.doFetch(`${creds.serverUrl}/remote.php/dav/`, {
        method: "SEARCH",
        headers: {
          ...this.authHeaders(creds),
          "Content-Type": "text/xml; charset=utf-8",
        },
        body: searchBody,
      });

      if (response.status === 207) {
        const xml = await response.text();
        return parseMultistatusXml(xml, `/remote.php/dav/files/${creds.username}`);
      }
      // Fall back on 404, 405, 501, 503, etc.
      if (response.status === 401) {
        throw new ClaroDriveError(
          "Claro drive rejected credentials (HTTP 401).",
          {
            status: 401,
            code: "CLARO_UNAUTHORIZED",
            hint: "Verify your Claro drive username and App Password, or re-authenticate via Login Flow v2.",
          }
        );
      }
      return null;
    } catch (err) {
      if (err instanceof ClaroDriveError && err.status === 401) {
        throw err;
      }
      return null;
    }
  }

  private async ocsRequest(
    creds: ClaroCredentials,
    method: "GET" | "POST" | "DELETE",
    pathAndQuery: string,
    extraHeaders: Record<string, string> = {},
    body?: string
  ): Promise<unknown> {
    const response = await this.doFetch(`${creds.serverUrl}${pathAndQuery}`, {
      method,
      headers: {
        ...this.authHeaders(creds),
        "OCS-APIRequest": "true",
        Accept: "application/json",
        ...extraHeaders,
      },
      body,
    });

    if (response.status === 401) {
      throw new ClaroDriveError("Claro drive rejected credentials (HTTP 401).", {
        status: 401,
        code: "CLARO_UNAUTHORIZED",
        hint: "Re-authenticate via Login Flow v2 or update your App Password.",
      });
    }

    const rawText = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      throw new ClaroDriveError(
        `Claro drive OCS returned non-JSON response (HTTP ${response.status}).`,
        { status: 502, code: "OCS_INVALID_JSON" }
      );
    }

    if (!isRecord(payload) || !isRecord(payload["ocs"])) {
      throw new ClaroDriveError("Unexpected OCS envelope from Claro drive.", {
        status: 502,
        code: "OCS_INVALID_ENVELOPE",
      });
    }

    const meta = isRecord(payload["ocs"]["meta"]) ? payload["ocs"]["meta"] : null;
    const status = meta?.["status"];
    const statusCode =
      typeof meta?.["statuscode"] === "number" ? meta["statuscode"] : response.status;
    const message = typeof meta?.["message"] === "string" ? meta["message"] : "OCS error";

    if (!response.ok || (status && status !== "ok" && statusCode >= 400)) {
      const httpStatus = statusCode >= 400 && statusCode <= 599 ? statusCode : 502;
      throw new ClaroDriveError(`Claro drive OCS error: ${message}`, {
        status: httpStatus,
        code: `OCS_${statusCode}`,
      });
    }

    return payload["ocs"]["data"];
  }

  private async ensureWebDavOk(
    response: Response,
    targetPath: string,
    allowedStatuses: number[]
  ): Promise<void> {
    if (allowedStatuses.includes(response.status)) {
      return;
    }

    if (response.status === 401) {
      throw new ClaroDriveError("Claro drive rejected credentials (HTTP 401).", {
        status: 401,
        code: "CLARO_UNAUTHORIZED",
        hint: "Verify username/App Password or re-run Login Flow v2.",
      });
    }
    if (response.status === 403) {
      throw new ClaroDriveError(`Access denied for path: ${targetPath}`, {
        status: 403,
        code: "FORBIDDEN",
      });
    }
    if (response.status === 404) {
      throw new ClaroDriveError(`Path not found in Claro drive: ${targetPath}`, {
        status: 404,
        code: "NOT_FOUND",
      });
    }
    if (response.status === 409) {
      throw new ClaroDriveError(
        `Conflict for path: ${targetPath} (parent folder may not exist).`,
        {
          status: 409,
          code: "CONFLICT",
          hint: "Create parent folders first using claro_create_folder.",
        }
      );
    }
    if (response.status === 405) {
      throw new ClaroDriveError(
        `Method not allowed for path: ${targetPath} (item may already exist or target is invalid).`,
        {
          status: 405,
          code: "METHOD_NOT_ALLOWED",
        }
      );
    }
    if (response.status === 507) {
      throw new ClaroDriveError("Insufficient storage quota on Claro drive.", {
        status: 507,
        code: "INSUFFICIENT_STORAGE",
      });
    }
    if (response.status === 503) {
      throw new ClaroDriveError(
        `Claro drive temporarily unavailable or endpoint disabled (HTTP 503) for ${targetPath}.`,
        {
          status: 503,
          code: "SERVICE_UNAVAILABLE",
        }
      );
    }

    throw new ClaroDriveError(
      `Claro drive WebDAV request failed with HTTP ${response.status} for ${targetPath}.`,
      {
        status: response.status >= 400 && response.status < 600 ? response.status : 502,
        code: `WEBDAV_${response.status}`,
      }
    );
  }

  private async doFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (err instanceof ClaroDriveError) {
        throw err;
      }
      const message =
        err instanceof Error ? err.message : "Network error contacting Claro drive";
      throw new ClaroDriveError(`Network error contacting Claro drive: ${message}`, {
        status: 502,
        code: "NETWORK_ERROR",
        hint: "Check connectivity and that CLARO_DRIVE_SERVER_URL is reachable.",
      });
    }
  }
}
