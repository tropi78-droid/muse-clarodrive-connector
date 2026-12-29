export function buildOpenApiSpec(options: {
  publicBaseUrl: string;
  readOnlyMode: boolean;
}): Record<string, unknown> {
  const paths: Record<string, unknown> = {
    "/health": {
      get: {
        operationId: "healthCheck",
        summary: "Connector health check",
        "x-muse-permission": "read",
        security: [],
        responses: {
          "200": {
            description: "Service is healthy",
          },
        },
      },
    },
    "/api/v1/status": {
      get: {
        operationId: "claro_status",
        summary: "Check Claro drive node status and connector session",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "serverUrl",
            in: "query",
            required: false,
            schema: { type: "string", format: "uri" },
            description: "Optional Claro drive Global Scale node URL.",
          },
        ],
        responses: {
          "200": { description: "Status returned" },
          "401": { description: "Missing or invalid connector Bearer token" },
        },
      },
    },
    "/api/v1/tools": {
      get: {
        operationId: "listConnectorTools",
        summary: "List active connector tools and Muse permission classifications",
        "x-muse-permission": "read",
        responses: {
          "200": { description: "Tool catalog" },
        },
      },
    },
    "/api/v1/account": {
      get: {
        operationId: "claro_get_account",
        summary: "Get Claro drive user profile and storage quota",
        "x-muse-permission": "read",
        responses: {
          "200": { description: "Account info and quota" },
          "401": { description: "Authentication required" },
        },
      },
    },
    "/api/v1/files": {
      get: {
        operationId: "claro_list_files",
        summary: "List files and folders inside a directory",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "path",
            in: "query",
            required: false,
            schema: { type: "string", default: "/" },
          },
        ],
        responses: {
          "200": { description: "Directory listing" },
          "404": { description: "Directory not found" },
        },
      },
      ...(!options.readOnlyMode
        ? {
            delete: {
              operationId: "claro_delete_item",
              summary: "Delete a file or folder (moves to Nextcloud trashbin if enabled)",
              "x-muse-permission": "sensitive_write",
              parameters: [
                {
                  name: "path",
                  in: "query",
                  required: true,
                  schema: { type: "string" },
                },
              ],
              responses: {
                "200": { description: "Item deleted" },
                "400": { description: "Invalid path (root deletion denied)" },
                "404": { description: "Item not found" },
              },
            },
          }
        : {}),
    },
    "/api/v1/files/info": {
      get: {
        operationId: "claro_get_file_info",
        summary: "Get metadata for a single file or folder",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "path",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": { description: "File metadata" },
          "404": { description: "Not found" },
        },
      },
    },
    "/api/v1/files/search": {
      get: {
        operationId: "claro_search_files",
        summary: "Search files and folders by filename",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "q",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "scopePath",
            in: "query",
            required: false,
            schema: { type: "string", default: "/" },
          },
          {
            name: "maxResults",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
          },
          {
            name: "maxDepth",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 6, default: 3 },
          },
        ],
        responses: {
          "200": { description: "Search results" },
        },
      },
    },
    "/api/v1/files/content": {
      get: {
        operationId: "claro_read_file",
        summary: "Download or read a file as UTF-8 text or base64",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "path",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "encoding",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["utf8", "base64"] },
          },
        ],
        responses: {
          "200": { description: "File content and metadata" },
          "404": { description: "File not found" },
          "413": { description: "File exceeds download limit" },
        },
      },
    },
    "/api/v1/shares": {
      get: {
        operationId: "claro_list_shares",
        summary: "List existing shares and public links",
        "x-muse-permission": "read",
        parameters: [
          {
            name: "path",
            in: "query",
            required: false,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": { description: "List of shares" },
        },
      },
      ...(!options.readOnlyMode
        ? {
            post: {
              operationId: "claro_create_public_share",
              summary: "Create a public link for a file or folder",
              "x-muse-permission": "sensitive_write",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["path"],
                      properties: {
                        path: { type: "string" },
                        password: { type: "string" },
                        expireDate: { type: "string", example: "2027-01-31" },
                        permissions: { type: "integer", default: 1, minimum: 1, maximum: 31 },
                        label: { type: "string" },
                        note: { type: "string" },
                      },
                    },
                  },
                },
              },
              responses: {
                "201": { description: "Public share created" },
              },
            },
          }
        : {}),
    },
  };

  if (!options.readOnlyMode) {
    paths["/api/v1/auth/login-v2/start"] = {
      post: {
        operationId: "claro_login_start",
        summary: "Start Nextcloud Login Flow v2 for Claro drive",
        "x-muse-permission": "write",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  serverUrl: { type: "string", format: "uri" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Browser loginUrl and flowId returned" },
        },
      },
    };
    paths["/api/v1/auth/login-v2/poll"] = {
      post: {
        operationId: "claro_login_poll",
        summary: "Poll Nextcloud Login Flow v2 completion",
        "x-muse-permission": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["flowId"],
                properties: {
                  flowId: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Authorization status (pending, authorized, expired)" },
        },
      },
    };
    paths["/api/v1/auth/logout"] = {
      post: {
        operationId: "claro_logout",
        summary: "Disconnect Claro drive session and clear encrypted App Password",
        "x-muse-permission": "sensitive_write",
        responses: {
          "200": { description: "Session cleared" },
        },
      },
    };
    paths["/api/v1/folders"] = {
      post: {
        operationId: "claro_create_folder",
        summary: "Create a folder (recursive by default)",
        "x-muse-permission": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["path"],
                properties: {
                  path: { type: "string" },
                  recursive: { type: "boolean", default: true },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Folder created" },
        },
      },
    };
    paths["/api/v1/files/upload"] = {
      post: {
        operationId: "claro_upload_file",
        summary: "Upload a UTF-8 or base64 file",
        "x-muse-permission": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["path", "content"],
                properties: {
                  path: { type: "string" },
                  content: { type: "string" },
                  encoding: { type: "string", enum: ["utf8", "base64"], default: "utf8" },
                  contentType: { type: "string" },
                  overwrite: { type: "boolean", default: false },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "File uploaded" },
          "409": { description: "File already exists (overwrite=false)" },
        },
      },
    };
    paths["/api/v1/files/move"] = {
      post: {
        operationId: "claro_move_item",
        summary: "Move or rename a file or folder",
        "x-muse-permission": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["sourcePath", "destinationPath"],
                properties: {
                  sourcePath: { type: "string" },
                  destinationPath: { type: "string" },
                  overwrite: { type: "boolean", default: false },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Item moved" },
          "409": { description: "Destination exists" },
        },
      },
    };
    paths["/api/v1/files/copy"] = {
      post: {
        operationId: "claro_copy_item",
        summary: "Copy a file or folder",
        "x-muse-permission": "write",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["sourcePath", "destinationPath"],
                properties: {
                  sourcePath: { type: "string" },
                  destinationPath: { type: "string" },
                  overwrite: { type: "boolean", default: false },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Item copied" },
          "409": { description: "Destination exists" },
        },
      },
    };
    paths["/api/v1/shares/{shareId}"] = {
      delete: {
        operationId: "claro_delete_share",
        summary: "Revoke a share or public link",
        "x-muse-permission": "sensitive_write",
        parameters: [
          {
            name: "shareId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": { description: "Share revoked" },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Claro drive Connector API for Muse",
      version: "1.0.0",
      description:
        "REST API + OpenAPI 3.1 contract backed by Claro drive (Nextcloud 33.0.4 Global Scale: WebDAV, OCS v2, and Login Flow v2). Pairs with the Streamable HTTP MCP endpoint at /mcp.",
    },
    servers: [{ url: options.publicBaseUrl }],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description:
            "Connector API key configured via CONNECTOR_API_KEY. Store securely in Muse's Secure Credentials Store.",
        },
      },
    },
    paths,
  };
}
