import { z } from "zod";
import { ClaroDriveClient } from "../claro/client.js";
import { ClaroCredentials, ClaroDriveError, MusePermissionLevel } from "../types.js";

export interface ToolExecutionContext {
  client: ClaroDriveClient;
  overrideCreds?: ClaroCredentials;
  readOnlyMode: boolean;
}

export interface ConnectorTool<TShape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  permissionLevel: MusePermissionLevel;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  inputSchema: TShape;
  execute: (args: z.infer<z.ZodObject<TShape>>, ctx: ToolExecutionContext) => Promise<unknown>;
}

function defineTool<TShape extends z.ZodRawShape>(
  tool: ConnectorTool<TShape>
): ConnectorTool<TShape> {
  return tool;
}

export const claroStatusTool = defineTool({
  name: "claro_status",
  title: "Claro drive status",
  description:
    "Check Claro drive Nextcloud node availability (status.php) and whether the connector currently has an active authenticated session. Does not return secrets or passwords.",
  permissionLevel: "read",
  annotations: {
    title: "Check Claro drive status",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    serverUrl: z
      .string()
      .url()
      .optional()
      .describe(
        "Optional Claro drive Global Scale node URL (defaults to CLARO_DRIVE_SERVER_URL, e.g. https://i0000.clarodrive.com)."
      ),
  },
  execute: async (args, ctx) => {
    const serverStatus = await ctx.client.checkStatus(args.serverUrl);
    const auth = ctx.overrideCreds
      ? {
          authenticated: true,
          source: ctx.overrideCreds.source,
          serverUrl: ctx.overrideCreds.serverUrl,
          username: ctx.overrideCreds.username,
          persisted: false,
        }
      : ctx.client.getActiveAuthStatus();

    return {
      node: serverStatus,
      auth,
      readOnlyMode: ctx.readOnlyMode,
    };
  },
});

export const claroLoginStartTool = defineTool({
  name: "claro_login_start",
  title: "Start Claro drive Login Flow v2",
  description:
    "Initialize the official Nextcloud Login Flow v2 against Claro drive. Returns a browser loginUrl where the user authorizes access and generates an App Password without sharing their main password. Follow up with claro_login_poll using the returned flowId.",
  permissionLevel: "write",
  annotations: {
    title: "Start Login Flow v2",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    serverUrl: z
      .string()
      .url()
      .optional()
      .describe("Optional Claro drive Global Scale node URL (e.g. https://i0000.clarodrive.com)."),
  },
  execute: async (args, ctx) => ctx.client.startLoginFlowV2(args.serverUrl),
});

export const claroLoginPollTool = defineTool({
  name: "claro_login_poll",
  title: "Poll Claro drive Login Flow v2",
  description:
    "Poll an active Login Flow v2 session using its flowId. Once the user completes authorization in Claro drive, stores the issued Nextcloud App Password in the connector's encrypted session store.",
  permissionLevel: "write",
  annotations: {
    title: "Poll Login Flow v2",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    flowId: z.string().min(1).describe("The flowId returned by claro_login_start."),
  },
  execute: async (args, ctx) => ctx.client.pollLoginFlowV2(args.flowId),
});

export const claroLogoutTool = defineTool({
  name: "claro_logout",
  title: "Disconnect Claro drive session",
  description:
    "Clear the active Claro drive session and delete the encrypted persisted session file if configured. Sensitive action: disconnects account access.",
  permissionLevel: "sensitive_write",
  annotations: {
    title: "Disconnect Claro drive",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {},
  execute: async (_args, ctx) => {
    ctx.client.logout();
    return { disconnected: true, message: "Claro drive session cleared." };
  },
});

export const claroGetAccountTool = defineTool({
  name: "claro_get_account",
  title: "Get account profile and quota",
  description:
    "Retrieve the authenticated Claro drive user profile (id, displayName, email, locale) and storage quota usage (used, free, total, relative).",
  permissionLevel: "read",
  annotations: {
    title: "Get Claro drive account info",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {},
  execute: async (_args, ctx) => ctx.client.getUserInfo(ctx.overrideCreds),
});

export const claroListFilesTool = defineTool({
  name: "claro_list_files",
  title: "List directory contents",
  description:
    "List files and folders inside a Claro drive directory via WebDAV PROPFIND. Folders are returned before files, sorted alphabetically.",
  permissionLevel: "read",
  annotations: {
    title: "List Claro drive folder",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    path: z
      .string()
      .default("/")
      .describe("Directory path in Claro drive, e.g. '/' or '/Documentos/Proyectos'."),
  },
  execute: async (args, ctx) => {
    const items = await ctx.client.listDirectory(args.path, 1, ctx.overrideCreds);
    return { path: args.path || "/", count: items.length, items };
  },
});

export const claroGetFileInfoTool = defineTool({
  name: "claro_get_file_info",
  title: "Get file or folder metadata",
  description:
    "Retrieve metadata (size, MIME type, ETag, lastModified, fileId, permissions, favorite flag) for a specific file or folder in Claro drive.",
  permissionLevel: "read",
  annotations: {
    title: "Get Claro drive metadata",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    path: z.string().min(1).describe("Absolute path inside Claro drive, e.g. '/reporte.pdf'."),
  },
  execute: async (args, ctx) => ctx.client.getFileInfo(args.path, ctx.overrideCreds),
});

export const claroSearchFilesTool = defineTool({
  name: "claro_search_files",
  title: "Search files and folders",
  description:
    "Search for files and folders by name inside Claro drive. Uses native Nextcloud WebDAV SEARCH when available and automatically falls back to bounded recursive PROPFIND if the node disables /remote.php/dav/.",
  permissionLevel: "read",
  annotations: {
    title: "Search Claro drive",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    query: z.string().min(1).describe("Case-insensitive filename substring to search for."),
    scopePath: z
      .string()
      .default("/")
      .describe("Folder path where search starts (default '/')."),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(25)
      .describe("Maximum number of results to return (1-100)."),
    maxDepth: z
      .number()
      .int()
      .min(1)
      .max(6)
      .default(3)
      .describe("Maximum folder depth when using recursive PROPFIND fallback (1-6)."),
  },
  execute: async (args, ctx) =>
    ctx.client.searchFiles(args.query, {
      scopePath: args.scopePath,
      maxResults: args.maxResults,
      maxDepth: args.maxDepth,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroReadFileTool = defineTool({
  name: "claro_read_file",
  title: "Download or read file content",
  description:
    "Download a file from Claro drive. Text-based files (UTF-8, JSON, Markdown, CSV, code) are returned as utf8 strings by default; binary files are returned as base64 strings.",
  permissionLevel: "read",
  annotations: {
    title: "Read Claro drive file",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    path: z.string().min(1).describe("File path inside Claro drive."),
    encoding: z
      .enum(["utf8", "base64"])
      .optional()
      .describe("Optional override for response encoding ('utf8' or 'base64')."),
  },
  execute: async (args, ctx) =>
    ctx.client.downloadFile(args.path, {
      forceEncoding: args.encoding,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroCreateFolderTool = defineTool({
  name: "claro_create_folder",
  title: "Create folder",
  description:
    "Create a folder (and missing parent folders by default) in Claro drive via WebDAV MKCOL.",
  permissionLevel: "write",
  annotations: {
    title: "Create Claro drive folder",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    path: z
      .string()
      .min(1)
      .describe("Folder path to create, e.g. '/Proyectos/2027'."),
    recursive: z
      .boolean()
      .default(true)
      .describe("Create parent directories if they do not exist (default true)."),
  },
  execute: async (args, ctx) =>
    ctx.client.createFolder(args.path, {
      recursive: args.recursive,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroUploadFileTool = defineTool({
  name: "claro_upload_file",
  title: "Upload file",
  description:
    "Upload a UTF-8 text or base64-encoded file to Claro drive. Refuses to overwrite existing files unless overwrite=true is explicitly passed.",
  permissionLevel: "write",
  annotations: {
    title: "Upload file to Claro drive",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    path: z
      .string()
      .min(1)
      .describe("Destination file path including filename, e.g. '/Notas/resumen.md'."),
    content: z.string().describe("File content encoded as UTF-8 text or base64."),
    encoding: z
      .enum(["utf8", "base64"])
      .default("utf8")
      .describe("Encoding of the content field ('utf8' or 'base64')."),
    contentType: z
      .string()
      .optional()
      .describe("Optional MIME type header (e.g. 'text/markdown', 'application/pdf')."),
    overwrite: z
      .boolean()
      .default(false)
      .describe("Set true only after user approval to overwrite an existing file."),
  },
  execute: async (args, ctx) =>
    ctx.client.uploadFile(args.path, args.content, {
      encoding: args.encoding,
      contentType: args.contentType,
      overwrite: args.overwrite,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroMoveItemTool = defineTool({
  name: "claro_move_item",
  title: "Move or rename item",
  description:
    "Move or rename a file or folder inside Claro drive via WebDAV MOVE. Refuses to overwrite an existing destination unless overwrite=true is passed.",
  permissionLevel: "write",
  annotations: {
    title: "Move or rename in Claro drive",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    sourcePath: z.string().min(1).describe("Current file or folder path."),
    destinationPath: z.string().min(1).describe("New file or folder path."),
    overwrite: z
      .boolean()
      .default(false)
      .describe("Whether to overwrite destinationPath if it already exists."),
  },
  execute: async (args, ctx) =>
    ctx.client.moveItem(args.sourcePath, args.destinationPath, {
      overwrite: args.overwrite,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroCopyItemTool = defineTool({
  name: "claro_copy_item",
  title: "Copy item",
  description:
    "Copy a file or folder inside Claro drive via WebDAV COPY. Refuses to overwrite an existing destination unless overwrite=true is passed.",
  permissionLevel: "write",
  annotations: {
    title: "Copy in Claro drive",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    sourcePath: z.string().min(1).describe("Source file or folder path."),
    destinationPath: z.string().min(1).describe("Destination file or folder path."),
    overwrite: z
      .boolean()
      .default(false)
      .describe("Whether to overwrite destinationPath if it already exists."),
  },
  execute: async (args, ctx) =>
    ctx.client.copyItem(args.sourcePath, args.destinationPath, {
      overwrite: args.overwrite,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroDeleteItemTool = defineTool({
  name: "claro_delete_item",
  title: "Delete file or folder",
  description:
    "Sensitive action: delete a file or folder from Claro drive via WebDAV DELETE (moves it to the Nextcloud trashbin if enabled by the node, or deletes it). Always confirm the exact path with the user first.",
  permissionLevel: "sensitive_write",
  annotations: {
    title: "Delete from Claro drive",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    path: z
      .string()
      .min(1)
      .describe("Exact file or folder path to delete. Root ('/') is rejected."),
  },
  execute: async (args, ctx) => ctx.client.deleteItem(args.path, ctx.overrideCreds),
});

export const claroListSharesTool = defineTool({
  name: "claro_list_shares",
  title: "List shares and public links",
  description:
    "List existing Claro drive shares (public links, user shares, etc.) globally or for a specific file/folder path via OCS Sharing API v1.",
  permissionLevel: "read",
  annotations: {
    title: "List Claro drive shares",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    path: z
      .string()
      .optional()
      .describe("Optional file or folder path to filter shares."),
  },
  execute: async (args, ctx) => {
    const shares = await ctx.client.listShares(args.path, ctx.overrideCreds);
    return { count: shares.length, shares };
  },
});

export const claroCreatePublicShareTool = defineTool({
  name: "claro_create_public_share",
  title: "Create public share link",
  description:
    "Sensitive action: create a public link in Claro drive that makes a file or folder accessible to anyone with the URL (optionally protected by password and expiration date). Confirm path, password policy, expiration, and permissions with the user before calling.",
  permissionLevel: "sensitive_write",
  annotations: {
    title: "Create public link in Claro drive",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    path: z.string().min(1).describe("Path of the file or folder to share publicly."),
    password: z
      .string()
      .min(1)
      .optional()
      .describe("Optional password protecting the public link."),
    expireDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format")
      .optional()
      .describe("Optional expiration date in YYYY-MM-DD format."),
    permissions: z
      .number()
      .int()
      .min(1)
      .max(31)
      .default(1)
      .describe("Nextcloud share permissions bitmask (1 = read-only [default], 15 = edit, 17 = read + upload drop)."),
    label: z.string().max(120).optional().describe("Optional display label for the share."),
    note: z.string().max(1000).optional().describe("Optional note for recipients."),
  },
  execute: async (args, ctx) =>
    ctx.client.createPublicShare(args.path, {
      password: args.password,
      expireDate: args.expireDate,
      permissions: args.permissions,
      label: args.label,
      note: args.note,
      overrideCreds: ctx.overrideCreds,
    }),
});

export const claroDeleteShareTool = defineTool({
  name: "claro_delete_share",
  title: "Revoke share link",
  description:
    "Sensitive action: delete/revoke an existing Claro drive share or public link by shareId. Recipients will immediately lose access.",
  permissionLevel: "sensitive_write",
  annotations: {
    title: "Revoke Claro drive share",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    shareId: z.string().min(1).describe("Share ID returned by claro_list_shares or claro_create_public_share."),
  },
  execute: async (args, ctx) =>
    ctx.client.deleteShare(args.shareId, ctx.overrideCreds),
});

export const ALL_TOOLS: Array<ConnectorTool<z.ZodRawShape>> = [
  claroStatusTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroLoginStartTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroLoginPollTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroLogoutTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroGetAccountTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroListFilesTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroGetFileInfoTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroSearchFilesTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroReadFileTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroCreateFolderTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroUploadFileTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroMoveItemTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroCopyItemTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroDeleteItemTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroListSharesTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroCreatePublicShareTool as unknown as ConnectorTool<z.ZodRawShape>,
  claroDeleteShareTool as unknown as ConnectorTool<z.ZodRawShape>,
];

export function getActiveTools(readOnlyMode: boolean): Array<ConnectorTool<z.ZodRawShape>> {
  if (!readOnlyMode) {
    return ALL_TOOLS;
  }
  return ALL_TOOLS.filter((tool) => tool.permissionLevel === "read");
}

export function formatToolError(err: unknown): {
  error: string;
  code: string;
  status: number;
  hint?: string;
} {
  if (err instanceof ClaroDriveError) {
    return err.toJSON();
  }
  if (err instanceof Error) {
    return {
      error: err.message,
      code: "INTERNAL_ERROR",
      status: 500,
    };
  }
  return {
    error: "Unknown error occurred.",
    code: "UNKNOWN_ERROR",
    status: 500,
  };
}
