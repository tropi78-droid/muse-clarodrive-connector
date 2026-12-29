import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { ClaroDriveClient } from "../claro/client.js";
import { formatToolError, getActiveTools } from "../tools/catalog.js";
import { ClaroCredentials } from "../types.js";

export interface McpServerFactoryOptions {
  client: ClaroDriveClient;
  readOnlyMode: boolean;
  overrideCreds?: ClaroCredentials;
}

export function createClaroMcpServer(options: McpServerFactoryOptions): McpServer {
  const server = new McpServer({
    name: "claro-drive-connector",
    version: "1.0.0",
  });

  const tools = getActiveTools(options.readOnlyMode);

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = await tool.execute(args, {
            client: options.client,
            readOnlyMode: options.readOnlyMode,
            overrideCreds: options.overrideCreds,
          });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(result, null, 2),
              },
            ],
          };
        } catch (err) {
          const formatted = formatToolError(err);
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(formatted, null, 2),
              },
            ],
          };
        }
      }
    );
  }

  return server;
}

/**
 * Stateless Streamable HTTP MCP handler compatible with Muse Code, Muse Connector Platform,
 * and standard MCP clients behind horizontal scaling or proxies.
 */
export async function handleMcpHttpRequest(
  req: Request,
  res: Response,
  options: McpServerFactoryOptions
): Promise<void> {
  if (req.method === "GET" || req.method === "DELETE") {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed in stateless Streamable HTTP mode. Use POST /mcp.",
      },
      id: null,
    });
    return;
  }

  const server = createClaroMcpServer(options);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      const formatted = formatToolError(err);
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: formatted.error,
        },
        id: null,
      });
    }
  }
}
