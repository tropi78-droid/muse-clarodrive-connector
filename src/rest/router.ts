import { Router, Request, Response } from "express";
import { z } from "zod";
import { ClaroDriveClient } from "../claro/client.js";
import {
  formatToolError,
  getActiveTools,
} from "../tools/catalog.js";
import { ClaroCredentials, ClaroDriveError } from "../types.js";

declare global {
  namespace Express {
    interface Request {
      claroCreds?: ClaroCredentials;
    }
  }
}

export interface RestRouterOptions {
  client: ClaroDriveClient;
  readOnlyMode: boolean;
}

function sendError(res: Response, err: unknown): void {
  if (err instanceof z.ZodError) {
    res.status(400).json({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      status: 400,
      issues: err.issues.map((i) => ({
        path: i.path.join("."),
        message: i.message,
      })),
    });
    return;
  }
  const formatted = formatToolError(err);
  res.status(formatted.status >= 400 && formatted.status <= 599 ? formatted.status : 500).json(formatted);
}

function requireWritable(readOnlyMode: boolean): void {
  if (readOnlyMode) {
    throw new ClaroDriveError(
      "Connector is running in READ_ONLY_MODE. Write and sensitive actions are disabled.",
      {
        status: 403,
        code: "READ_ONLY_MODE",
      }
    );
  }
}

export function createRestRouter(options: RestRouterOptions): Router {
  const router = Router();
  const { client, readOnlyMode } = options;

  router.get("/tools", (_req: Request, res: Response) => {
    const tools = getActiveTools(readOnlyMode).map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      permissionLevel: t.permissionLevel,
      annotations: t.annotations,
    }));
    res.json({ readOnlyMode, count: tools.length, tools });
  });

  router.get("/status", async (req: Request, res: Response) => {
    try {
      const serverUrl =
        typeof req.query["serverUrl"] === "string" && req.query["serverUrl"].trim()
          ? req.query["serverUrl"].trim()
          : undefined;
      const node = await client.checkStatus(serverUrl);
      const auth = req.claroCreds
        ? {
            authenticated: true,
            source: req.claroCreds.source,
            serverUrl: req.claroCreds.serverUrl,
            username: req.claroCreds.username,
            persisted: false,
          }
        : client.getActiveAuthStatus();

      res.json({ node, auth, readOnlyMode });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/auth/login-v2/start", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({ serverUrl: z.string().url().optional() });
      const body = schema.parse(req.body ?? {});
      const result = await client.startLoginFlowV2(body.serverUrl);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/auth/login-v2/poll", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({ flowId: z.string().min(1) });
      const body = schema.parse(req.body ?? {});
      const result = await client.pollLoginFlowV2(body.flowId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/auth/logout", (_req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      client.logout();
      res.json({ disconnected: true, message: "Claro drive session cleared." });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/account", async (req: Request, res: Response) => {
    try {
      const profile = await client.getUserInfo(req.claroCreds);
      res.json(profile);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/files", async (req: Request, res: Response) => {
    try {
      const targetPath =
        typeof req.query["path"] === "string" && req.query["path"].trim()
          ? req.query["path"]
          : "/";
      const items = await client.listDirectory(targetPath, 1, req.claroCreds);
      res.json({ path: targetPath, count: items.length, items });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/files/info", async (req: Request, res: Response) => {
    try {
      const targetPath = z.string().min(1).parse(req.query["path"]);
      const info = await client.getFileInfo(targetPath, req.claroCreds);
      res.json(info);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/files/search", async (req: Request, res: Response) => {
    try {
      const querySchema = z.object({
        q: z.string().min(1),
        scopePath: z.string().default("/"),
        maxResults: z.coerce.number().int().min(1).max(100).default(25),
        maxDepth: z.coerce.number().int().min(1).max(6).default(3),
      });
      const q = querySchema.parse(req.query);
      const result = await client.searchFiles(q.q, {
        scopePath: q.scopePath,
        maxResults: q.maxResults,
        maxDepth: q.maxDepth,
        overrideCreds: req.claroCreds,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/files/content", async (req: Request, res: Response) => {
    try {
      const querySchema = z.object({
        path: z.string().min(1),
        encoding: z.enum(["utf8", "base64"]).optional(),
      });
      const q = querySchema.parse(req.query);
      const file = await client.downloadFile(q.path, {
        forceEncoding: q.encoding,
        overrideCreds: req.claroCreds,
      });
      res.json(file);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/folders", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({
        path: z.string().min(1),
        recursive: z.boolean().default(true),
      });
      const body = schema.parse(req.body ?? {});
      const result = await client.createFolder(body.path, {
        recursive: body.recursive,
        overrideCreds: req.claroCreds,
      });
      res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/files/upload", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({
        path: z.string().min(1),
        content: z.string(),
        encoding: z.enum(["utf8", "base64"]).default("utf8"),
        contentType: z.string().optional(),
        overwrite: z.boolean().default(false),
      });
      const body = schema.parse(req.body ?? {});
      const result = await client.uploadFile(body.path, body.content, {
        encoding: body.encoding,
        contentType: body.contentType,
        overwrite: body.overwrite,
        overrideCreds: req.claroCreds,
      });
      res.status(result.created ? 201 : 200).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/files/move", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({
        sourcePath: z.string().min(1),
        destinationPath: z.string().min(1),
        overwrite: z.boolean().default(false),
      });
      const body = schema.parse(req.body ?? {});
      const result = await client.moveItem(body.sourcePath, body.destinationPath, {
        overwrite: body.overwrite,
        overrideCreds: req.claroCreds,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/files/copy", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({
        sourcePath: z.string().min(1),
        destinationPath: z.string().min(1),
        overwrite: z.boolean().default(false),
      });
      const body = schema.parse(req.body ?? {});
      const result = await client.copyItem(body.sourcePath, body.destinationPath, {
        overwrite: body.overwrite,
        overrideCreds: req.claroCreds,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete("/files", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const targetPath = z.string().min(1).parse(req.query["path"]);
      const result = await client.deleteItem(targetPath, req.claroCreds);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.get("/shares", async (req: Request, res: Response) => {
    try {
      const targetPath =
        typeof req.query["path"] === "string" && req.query["path"].trim()
          ? req.query["path"]
          : undefined;
      const shares = await client.listShares(targetPath, req.claroCreds);
      res.json({ count: shares.length, shares });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/shares", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const schema = z.object({
        path: z.string().min(1),
        password: z.string().min(1).optional(),
        expireDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
          .optional(),
        permissions: z.number().int().min(1).max(31).default(1),
        label: z.string().max(120).optional(),
        note: z.string().max(1000).optional(),
      });
      const body = schema.parse(req.body ?? {});
      const share = await client.createPublicShare(body.path, {
        password: body.password,
        expireDate: body.expireDate,
        permissions: body.permissions,
        label: body.label,
        note: body.note,
        overrideCreds: req.claroCreds,
      });
      res.status(201).json(share);
    } catch (err) {
      sendError(res, err);
    }
  });

  router.delete("/shares/:shareId", async (req: Request, res: Response) => {
    try {
      requireWritable(readOnlyMode);
      const shareId = z.string().min(1).parse(req.params["shareId"]);
      const result = await client.deleteShare(shareId, req.claroCreds);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  return router;
}
