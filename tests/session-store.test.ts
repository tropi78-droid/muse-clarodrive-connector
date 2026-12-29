import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  safeEqualString,
  SessionStore,
  validateClaroServerUrl,
} from "../src/security/session-store.js";
import { normalizeDrivePath } from "../src/claro/client.js";

const tmpFiles: string[] = [];

afterEach(() => {
  for (const file of tmpFiles.splice(0)) {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
    }
  }
});

describe("session-store & security helpers", () => {
  it("encrypts and reloads credentials with AES-256-GCM", () => {
    const filePath = path.join(os.tmpdir(), `claro-session-${Date.now()}.json`);
    tmpFiles.push(filePath);

    const store1 = new SessionStore({
      sessionSecret: "super-strong-test-secret-1234567890",
      filePath,
    });
    store1.setCredentials({
      serverUrl: "https://i0000.clarodrive.com",
      username: "usuario@ejemplo.com",
      appPassword: "APP-PASSWORD-SECRET",
      source: "login_flow_v2",
      updatedAt: "2026-12-28T00:00:00.000Z",
    });

    const raw = fs.readFileSync(filePath, "utf8");
    expect(raw).not.toContain("APP-PASSWORD-SECRET");
    expect(raw).not.toContain("usuario@ejemplo.com");

    const store2 = new SessionStore({
      sessionSecret: "super-strong-test-secret-1234567890",
      filePath,
    });
    expect(store2.getCredentials()).toMatchObject({
      serverUrl: "https://i0000.clarodrive.com",
      username: "usuario@ejemplo.com",
      appPassword: "APP-PASSWORD-SECRET",
      source: "login_flow_v2",
    });

    const storeWrongKey = new SessionStore({
      sessionSecret: "different-secret",
      filePath,
    });
    expect(storeWrongKey.getCredentials()).toBeNull();
  });

  it("enforces HTTPS unless loopback or explicitly allowed", () => {
    expect(validateClaroServerUrl("https://i0000.clarodrive.com/")).toBe(
      "https://i0000.clarodrive.com"
    );
    expect(validateClaroServerUrl("http://127.0.0.1:8080/")).toBe(
      "http://127.0.0.1:8080"
    );
    expect(() => validateClaroServerUrl("http://evil.example.com")).toThrow();
    expect(() => validateClaroServerUrl("ftp://i0000.clarodrive.com")).toThrow();
  });

  it("blocks path traversal and normalizes slashes", () => {
    expect(normalizeDrivePath("")).toBe("/");
    expect(normalizeDrivePath("Documentos\\2026/archivo.txt")).toBe(
      "/Documentos/2026/archivo.txt"
    );
    expect(() => normalizeDrivePath("/Documentos/../../etc/passwd")).toThrow();
    expect(() => normalizeDrivePath("/a\0b")).toThrow();
  });

  it("compares API keys in constant time", () => {
    expect(safeEqualString("abc-123", "abc-123")).toBe(true);
    expect(safeEqualString("abc-123", "abc-124")).toBe(false);
    expect(safeEqualString("short", "longer-token")).toBe(false);
  });
});
