import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ClaroCredentials, ClaroDriveError } from "../types.js";

interface EncryptedEnvelope {
  v: 1;
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
}

interface PendingFlow {
  flowId: string;
  serverUrl: string;
  pollEndpoint: string;
  pollToken: string;
  loginUrl: string;
  createdAt: number;
  expiresAt: number;
}

const FLOW_TTL_MS = 20 * 60 * 1000; // Nextcloud Login Flow v2 tokens expire in 20 minutes

export function deriveEncryptionKey(secret: string): Buffer {
  if (secret.trim().length > 0) {
    return crypto.createHash("sha256").update(secret.trim()).digest();
  }
  return crypto.randomBytes(32);
}

export function validateClaroServerUrl(
  rawUrl: string,
  allowInsecureHttp = false
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ClaroDriveError("Invalid Claro drive server URL.", {
      status: 400,
      code: "INVALID_SERVER_URL",
      hint: "Provide a valid HTTPS URL such as https://i0000.clarodrive.com.",
    });
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLoopback =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1";

  if (parsed.protocol === "http:") {
    if (!allowInsecureHttp && !isLoopback) {
      throw new ClaroDriveError(
        "Claro drive server URL must use HTTPS (HTTP is only allowed for localhost or when ALLOW_INSECURE_HTTP=true).",
        {
          status: 400,
          code: "INSECURE_SERVER_URL",
        }
      );
    }
  } else if (parsed.protocol !== "https:") {
    throw new ClaroDriveError("Claro drive server URL must use HTTPS.", {
      status: 400,
      code: "INVALID_SERVER_PROTOCOL",
    });
  }

  // Strip credentials, query, and hash from the server base URL
  const cleaned = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(
    /\/+$/,
    ""
  );
  return cleaned;
}

export class SessionStore {
  private readonly key: Buffer;
  private readonly filePath: string;
  private readonly hasExplicitSecret: boolean;
  private activeSession: ClaroCredentials | null = null;
  private readonly pendingFlows = new Map<string, PendingFlow>();

  constructor(options: { sessionSecret?: string; filePath?: string } = {}) {
    const secret = options.sessionSecret?.trim() ?? "";
    this.hasExplicitSecret = secret.length > 0;
    this.key = deriveEncryptionKey(secret);
    this.filePath = options.filePath?.trim() ?? "";

    if (this.filePath && this.hasExplicitSecret) {
      this.loadFromDisk();
    }
  }

  public getCredentials(): ClaroCredentials | null {
    return this.activeSession ? { ...this.activeSession } : null;
  }

  public setCredentials(creds: ClaroCredentials): void {
    this.activeSession = { ...creds };
    if (this.filePath && this.hasExplicitSecret) {
      this.saveToDisk(creds);
    }
  }

  public clearCredentials(): void {
    this.activeSession = null;
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        fs.unlinkSync(this.filePath);
      } catch {
        // Ignore unlink errors during cleanup
      }
    }
  }

  public createPendingFlow(flow: {
    serverUrl: string;
    pollEndpoint: string;
    pollToken: string;
    loginUrl: string;
  }): PendingFlow {
    this.pruneExpiredFlows();
    const now = Date.now();
    const entry: PendingFlow = {
      flowId: crypto.randomUUID(),
      serverUrl: flow.serverUrl,
      pollEndpoint: flow.pollEndpoint,
      pollToken: flow.pollToken,
      loginUrl: flow.loginUrl,
      createdAt: now,
      expiresAt: now + FLOW_TTL_MS,
    };
    this.pendingFlows.set(entry.flowId, entry);
    return entry;
  }

  public getPendingFlow(flowId: string): PendingFlow | null {
    this.pruneExpiredFlows();
    const flow = this.pendingFlows.get(flowId);
    if (!flow) {
      return null;
    }
    return { ...flow };
  }

  public deletePendingFlow(flowId: string): void {
    this.pendingFlows.delete(flowId);
  }

  public isPersisted(): boolean {
    return Boolean(this.filePath && this.hasExplicitSecret);
  }

  private pruneExpiredFlows(): void {
    const now = Date.now();
    for (const [id, flow] of this.pendingFlows.entries()) {
      if (flow.expiresAt <= now) {
        this.pendingFlows.delete(id);
      }
    }
  }

  private saveToDisk(creds: ClaroCredentials): void {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(creds), "utf8");
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    const envelope: EncryptedEnvelope = {
      v: 1,
      alg: "aes-256-gcm",
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };

    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(envelope, null, 2), {
      mode: 0o600,
    });
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.filePath)) {
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const envelope = JSON.parse(raw) as EncryptedEnvelope;
      if (
        envelope.v !== 1 ||
        envelope.alg !== "aes-256-gcm" ||
        !envelope.iv ||
        !envelope.tag ||
        !envelope.ciphertext
      ) {
        return;
      }

      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        this.key,
        Buffer.from(envelope.iv, "base64")
      );
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");

      const parsed = JSON.parse(decrypted) as ClaroCredentials;
      if (parsed.serverUrl && parsed.username && parsed.appPassword) {
        this.activeSession = parsed;
      }
    } catch {
      // If secret changed or file is corrupted, ignore persisted session safely
      this.activeSession = null;
    }
  }
}

export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Perform a dummy compare to avoid short-circuiting noticeably
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
