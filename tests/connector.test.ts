import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AppConfig } from "../src/config.js";

interface MockNode {
  url: string;
  server: http.Server;
  approveFlow: (token: string) => void;
  files: Map<string, { content: Buffer; contentType: string; isDir: boolean }>;
  shares: Map<
    string,
    {
      id: string;
      path: string;
      share_type: number;
      url: string;
      token: string;
      permissions: number;
      expiration: string | null;
      password: string | null;
      label: string | null;
      note: string | null;
    }
  >;
}

function escapeXml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function buildPropfindXml(
  basePrefix: string,
  targetPath: string,
  depth: string,
  files: Map<string, { content: Buffer; contentType: string; isDir: boolean }>
): string {
  const normalizedTarget = targetPath === "/" ? "/" : targetPath.replace(/\/+$/, "");
  const entries: string[] = [];

  for (const [p, meta] of files.entries()) {
    const includeSelf = p === normalizedTarget;
    const isDirectChild =
      depth === "1" &&
      p !== normalizedTarget &&
      ((normalizedTarget === "/" && /^\/[^/]+$/.test(p)) ||
        (normalizedTarget !== "/" &&
          p.startsWith(`${normalizedTarget}/`) &&
          !p.slice(normalizedTarget.length + 1).includes("/")));

    if (!includeSelf && !isDirectChild) {
      continue;
    }

    const encodedPath =
      p === "/"
        ? "/"
        : `/${p
            .slice(1)
            .split("/")
            .map((s) => encodeURIComponent(s))
            .join("/")}${meta.isDir ? "/" : ""}`;

    entries.push(`
      <d:response>
        <d:href>${escapeXml(`${basePrefix}${encodedPath}`)}</d:href>
        <d:propstat>
          <d:prop>
            <d:resourcetype>${meta.isDir ? "<d:collection/>" : ""}</d:resourcetype>
            ${
              meta.isDir
                ? ""
                : `<d:getcontentlength>${meta.content.byteLength}</d:getcontentlength><d:getcontenttype>${escapeXml(meta.contentType)}</d:getcontenttype>`
            }
            <d:getetag>"etag-${encodeURIComponent(p)}"</d:getetag>
            <d:getlastmodified>Mon, 28 Dec 2026 17:00:00 GMT</d:getlastmodified>
            <oc:fileid>${Math.abs(p.length * 10 + p.charCodeAt(0))}</oc:fileid>
          </d:prop>
          <d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat>
      </d:response>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">${entries.join("\n")}</d:multistatus>`;
}

async function startMockClaroNode(): Promise<MockNode> {
  const files = new Map<string, { content: Buffer; contentType: string; isDir: boolean }>([
    ["/", { content: Buffer.alloc(0), contentType: "inode/directory", isDir: true }],
    ["/Documentos", { content: Buffer.alloc(0), contentType: "inode/directory", isDir: true }],
    [
      "/Documentos/contrato.txt",
      {
        content: Buffer.from("Contrato de prueba Claro drive", "utf8"),
        contentType: "text/plain; charset=utf-8",
        isDir: false,
      },
    ],
  ]);
  const shares = new Map<string, MockNode["shares"] extends Map<string, infer V> ? V : never>();
  const approvedFlows = new Set<string>();
  let shareSeq = 1;
  let flowSeq = 1;
  let serverUrl = "";

  const server = http.createServer(async (req, res) => {
    const rawUrl = req.url ?? "/";
    const parsedUrl = new URL(rawUrl, serverUrl);
    const pathname = parsedUrl.pathname;

    const readBody = async (): Promise<Buffer> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    };

    if (pathname === "/status.php" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          installed: true,
          cache: "working",
          database: "working",
          maintenance: false,
          needsDbUpgrade: false,
          version: "33.0.4.1",
          versionstring: "33.0.4.1",
          productname: "Claro drive",
        })
      );
      return;
    }

    if (pathname === "/index.php/login/v2" && req.method === "POST") {
      const token = `flow-token-${flowSeq++}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          poll: {
            token,
            endpoint: `${serverUrl}/login/v2/poll`,
          },
          login: `${serverUrl}/login/v2/flow/${token}`,
        })
      );
      return;
    }

    if (pathname === "/login/v2/poll" && req.method === "POST") {
      const body = (await readBody()).toString("utf8");
      const token = new URLSearchParams(body).get("token") ?? "";
      if (!approvedFlows.has(token)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end("[]");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          server: serverUrl,
          loginName: "alice@clarodrive.mx",
          appPassword: "MOCK-APP-PASSWORD-123",
        })
      );
      return;
    }

    // Require Basic auth for WebDAV and OCS endpoints
    const expectedAuth = `Basic ${Buffer.from("alice@clarodrive.mx:MOCK-APP-PASSWORD-123").toString("base64")}`;
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "Content-Type": "application/xml" });
      res.end("<error>Unauthorized</error>");
      return;
    }

    // Simulate Claro drive /remote.php/dav/ returning 503 so recursive PROPFIND fallback is tested
    if (pathname.startsWith("/remote.php/dav/")) {
      res.writeHead(503, { "Content-Type": "application/xml" });
      res.end("<error>Service Unavailable</error>");
      return;
    }

    if (pathname === "/ocs/v2.php/cloud/user" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ocs: {
            meta: { status: "ok", statuscode: 200, message: "OK" },
            data: {
              id: "alice@clarodrive.mx",
              "display-name": "Alice Claro",
              email: "alice@clarodrive.mx",
              enabled: true,
              quota: { free: 9000, used: 1000, total: 10000, relative: 10, quota: 10000 },
            },
          },
        })
      );
      return;
    }

    if (pathname.startsWith("/ocs/v2.php/apps/files_sharing/api/v1/shares")) {
      if (req.method === "GET") {
        const filterPath = parsedUrl.searchParams.get("path");
        const list = [...shares.values()].filter(
          (s) => !filterPath || s.path === filterPath
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ocs: { meta: { status: "ok", statuscode: 200, message: "OK" }, data: list },
          })
        );
        return;
      }
      if (req.method === "POST") {
        const form = new URLSearchParams((await readBody()).toString("utf8"));
        const id = String(shareSeq++);
        const share = {
          id,
          path: form.get("path") ?? "/",
          share_type: Number(form.get("shareType") ?? 3),
          url: `${serverUrl}/s/token-${id}`,
          token: `token-${id}`,
          permissions: Number(form.get("permissions") ?? 1),
          expiration: form.get("expireDate"),
          password: form.get("password"),
          label: form.get("label"),
          note: form.get("note"),
        };
        shares.set(id, share);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ocs: { meta: { status: "ok", statuscode: 200, message: "OK" }, data: share },
          })
        );
        return;
      }
      if (req.method === "DELETE") {
        const id = pathname.split("/").pop() ?? "";
        shares.delete(id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ocs: { meta: { status: "ok", statuscode: 200, message: "OK" }, data: [] },
          })
        );
        return;
      }
    }

    if (pathname.startsWith("/remote.php/webdav")) {
      const relRaw = pathname.slice("/remote.php/webdav".length) || "/";
      const relDecoded = decodeURIComponent(relRaw).replace(/\/+$/, "") || "/";

      if (req.method === "PROPFIND") {
        if (!files.has(relDecoded)) {
          res.writeHead(404);
          res.end();
          return;
        }
        const depth = String(req.headers["depth"] ?? "1");
        res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8" });
        res.end(buildPropfindXml("/remote.php/webdav", relDecoded, depth, files));
        return;
      }

      if (req.method === "GET") {
        const entry = files.get(relDecoded);
        if (!entry || entry.isDir) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": entry.contentType,
          "Content-Length": String(entry.content.byteLength),
          ETag: `"etag-${encodeURIComponent(relDecoded)}"`,
        });
        res.end(entry.content);
        return;
      }

      if (req.method === "PUT") {
        if (req.headers["if-none-match"] === "*" && files.has(relDecoded)) {
          res.writeHead(412);
          res.end();
          return;
        }
        const existed = files.has(relDecoded);
        const content = await readBody();
        files.set(relDecoded, {
          content,
          contentType: String(req.headers["content-type"] ?? "application/octet-stream"),
          isDir: false,
        });
        res.writeHead(existed ? 204 : 201, {
          ETag: `"etag-put-${encodeURIComponent(relDecoded)}"`,
        });
        res.end();
        return;
      }

      if (req.method === "MKCOL") {
        if (files.has(relDecoded)) {
          res.writeHead(405);
          res.end();
          return;
        }
        files.set(relDecoded, {
          content: Buffer.alloc(0),
          contentType: "inode/directory",
          isDir: true,
        });
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === "MOVE" || req.method === "COPY") {
        const destHeader = String(req.headers["destination"] ?? "");
        const destPath = decodeURIComponent(
          new URL(destHeader).pathname.slice("/remote.php/webdav".length)
        ).replace(/\/+$/, "");
        const srcEntry = files.get(relDecoded);
        if (!srcEntry) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (req.headers["overwrite"] === "F" && files.has(destPath)) {
          res.writeHead(412);
          res.end();
          return;
        }
        const overwritten = files.has(destPath);
        files.set(destPath, { ...srcEntry, content: Buffer.from(srcEntry.content) });
        if (req.method === "MOVE") {
          files.delete(relDecoded);
        }
        res.writeHead(overwritten ? 204 : 201);
        res.end();
        return;
      }

      if (req.method === "DELETE") {
        if (!files.has(relDecoded)) {
          res.writeHead(404);
          res.end();
          return;
        }
        files.delete(relDecoded);
        res.writeHead(204);
        res.end();
        return;
      }
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  serverUrl = `http://127.0.0.1:${addr.port}`;

  return {
    url: serverUrl,
    server,
    approveFlow: (token: string) => approvedFlows.add(token),
    files,
    shares,
  };
}

function makeConfig(overrides: Partial<AppConfig>): AppConfig {
  return {
    port: 0,
    host: "127.0.0.1",
    publicBaseUrl: "http://127.0.0.1:3000",
    connectorApiKey: "test-bearer-key",
    sessionSecret: "test-session-secret",
    sessionStorePath: "",
    claroDriveServerUrl: "https://i0000.clarodrive.com",
    claroDriveUsername: "",
    claroDriveAppPassword: "",
    allowPerRequestCredentials: false,
    allowInsecureHttp: false,
    readOnlyMode: false,
    corsOrigin: "*",
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 1000,
    maxUploadBytes: 5 * 1024 * 1024,
    maxDownloadBytes: 5 * 1024 * 1024,
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop()!;
    await close();
  }
});

describe("Muse Claro drive Connector E2E", () => {
  it("supports Login Flow v2, REST CRUD, search fallback, sharing, and MCP Streamable HTTP", async () => {
    const mockNode = await startMockClaroNode();
    closers.push(
      () => new Promise((resolve) => mockNode.server.close(() => resolve()))
    );

    const { app } = createApp(
      makeConfig({
        claroDriveServerUrl: mockNode.url,
        allowInsecureHttp: true,
      })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => server.close(() => resolve())));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const authHeaders = {
      Authorization: "Bearer test-bearer-key",
      "Content-Type": "application/json",
    };

    // 1. Public health & OpenAPI 3.1
    const health = await (await fetch(`${baseUrl}/health`)).json();
    expect(health).toMatchObject({ ok: true, readOnlyMode: false });

    const openapi = (await (await fetch(`${baseUrl}/openapi.json`)).json()) as {
      openapi: string;
      paths: Record<string, Record<string, { "x-muse-permission"?: string }>>;
    };
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.paths["/api/v1/shares"]?.post?.["x-muse-permission"]).toBe(
      "sensitive_write"
    );

    // 2. Bearer auth enforcement
    const unauthRes = await fetch(`${baseUrl}/api/v1/files`);
    expect(unauthRes.status).toBe(401);

    // 3. Login Flow v2: start -> pending -> approve -> authorized
    const startRes = await fetch(`${baseUrl}/api/v1/auth/login-v2/start`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(startRes.status).toBe(200);
    const init = (await startRes.json()) as { flowId: string; loginUrl: string };
    const flowToken = init.loginUrl.split("/").pop()!;

    const pendingRes = (await (
      await fetch(`${baseUrl}/api/v1/auth/login-v2/poll`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ flowId: init.flowId }),
      })
    ).json()) as { status: string };
    expect(pendingRes.status).toBe("pending");

    mockNode.approveFlow(flowToken);

    const authRes = (await (
      await fetch(`${baseUrl}/api/v1/auth/login-v2/poll`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ flowId: init.flowId }),
      })
    ).json()) as { status: string; username: string };
    expect(authRes).toMatchObject({
      status: "authorized",
      username: "alice@clarodrive.mx",
    });

    // 4. Account info + list + search fallback
    const account = (await (
      await fetch(`${baseUrl}/api/v1/account`, { headers: authHeaders })
    ).json()) as { displayName: string; quota: { total: number } };
    expect(account.displayName).toBe("Alice Claro");
    expect(account.quota.total).toBe(10000);

    const search = (await (
      await fetch(`${baseUrl}/api/v1/files/search?q=contrato`, {
        headers: authHeaders,
      })
    ).json()) as { strategy: string; items: Array<{ path: string }> };
    expect(search.strategy).toBe("recursive_propfind");
    expect(search.items.map((i) => i.path)).toContain("/Documentos/contrato.txt");

    // 5. Upload (conflict protection) + read + create folder + move + copy + delete
    const folderRes = await fetch(`${baseUrl}/api/v1/folders`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: "/Proyectos/Muse", recursive: true }),
    });
    expect(folderRes.status).toBe(201);

    const uploadRes = await fetch(`${baseUrl}/api/v1/files/upload`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        path: "/Proyectos/Muse/hola.md",
        content: "# Hola Muse\nConectado a Claro drive",
        contentType: "text/markdown",
      }),
    });
    expect(uploadRes.status).toBe(201);

    const conflictRes = await fetch(`${baseUrl}/api/v1/files/upload`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        path: "/Proyectos/Muse/hola.md",
        content: "overwrite blocked",
      }),
    });
    expect(conflictRes.status).toBe(409);

    const readRes = (await (
      await fetch(`${baseUrl}/api/v1/files/content?path=/Proyectos/Muse/hola.md`, {
        headers: authHeaders,
      })
    ).json()) as { encoding: string; content: string };
    expect(readRes.encoding).toBe("utf8");
    expect(readRes.content).toContain("Conectado a Claro drive");

    const copyRes = await fetch(`${baseUrl}/api/v1/files/copy`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sourcePath: "/Proyectos/Muse/hola.md",
        destinationPath: "/Proyectos/Muse/hola-copia.md",
      }),
    });
    expect(copyRes.status).toBe(200);

    const moveRes = await fetch(`${baseUrl}/api/v1/files/move`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sourcePath: "/Proyectos/Muse/hola-copia.md",
        destinationPath: "/Proyectos/Muse/hola-movido.md",
      }),
    });
    expect(moveRes.status).toBe(200);

    // 6. Share create/list/delete
    const shareRes = await fetch(`${baseUrl}/api/v1/shares`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        path: "/Proyectos/Muse/hola.md",
        expireDate: "2027-12-31",
        permissions: 1,
      }),
    });
    expect(shareRes.status).toBe(201);
    const share = (await shareRes.json()) as { id: string; url: string };
    expect(share.url).toContain("/s/token-");

    const delShareRes = await fetch(`${baseUrl}/api/v1/shares/${share.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delShareRes.status).toBe(200);

    // 7. MCP Streamable HTTP: initialize, tools/list, tools/call
    const mcpHeaders = {
      ...authHeaders,
      Accept: "application/json, text/event-stream",
    };

    const mcpListRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(mcpListRes.status).toBe(200);
    const mcpList = (await mcpListRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }>;
      };
    };
    expect(mcpList.result.tools.length).toBe(17);
    const deleteTool = mcpList.result.tools.find((t) => t.name === "claro_delete_item");
    expect(deleteTool?.annotations?.destructiveHint).toBe(true);
    expect(deleteTool?.annotations?.readOnlyHint).toBe(false);

    const mcpCallRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "claro_list_files",
          arguments: { path: "/Proyectos/Muse" },
        },
      }),
    });
    expect(mcpCallRes.status).toBe(200);
    const mcpCall = (await mcpCallRes.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(mcpCall.result.isError).toBeFalsy();
    const parsedListing = JSON.parse(mcpCall.result.content[0]!.text) as {
      items: Array<{ name: string }>;
    };
    expect(parsedListing.items.map((i) => i.name)).toEqual([
      "hola-movido.md",
      "hola.md",
    ]);

    // 8. Delete item & refuse root delete
    const delRes = await fetch(`${baseUrl}/api/v1/files?path=/Proyectos/Muse/hola-movido.md`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);

    const rootDelRes = await fetch(`${baseUrl}/api/v1/files?path=/`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(rootDelRes.status).toBe(400);
  });

  it("enforces READ_ONLY_MODE across REST, OpenAPI, and MCP", async () => {
    const mockNode = await startMockClaroNode();
    closers.push(
      () => new Promise((resolve) => mockNode.server.close(() => resolve()))
    );

    const { app } = createApp(
      makeConfig({
        claroDriveServerUrl: mockNode.url,
        claroDriveUsername: "alice@clarodrive.mx",
        claroDriveAppPassword: "MOCK-APP-PASSWORD-123",
        allowInsecureHttp: true,
        readOnlyMode: true,
      })
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => server.close(() => resolve())));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const authHeaders = {
      Authorization: "Bearer test-bearer-key",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const listRes = await fetch(`${baseUrl}/api/v1/files`, { headers: authHeaders });
    expect(listRes.status).toBe(200);

    const blockedUpload = await fetch(`${baseUrl}/api/v1/files/upload`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ path: "/x.txt", content: "nope" }),
    });
    expect(blockedUpload.status).toBe(403);

    const openapi = (await (await fetch(`${baseUrl}/openapi.json`)).json()) as {
      paths: Record<string, unknown>;
    };
    expect(openapi.paths["/api/v1/files/upload"]).toBeUndefined();

    const mcpListRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    const mcpList = (await mcpListRes.json()) as {
      result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
    };
    expect(mcpList.result.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(
      true
    );
    expect(mcpList.result.tools.length).toBe(7);
  });
});
