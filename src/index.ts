import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { loadUserLingualConfig, type LingualConfig } from "pi-lingual/core";
import { PKG_VERSION, type McpServerOptions } from "./config.js";
import { getLingualPrompt, listLingualPrompts } from "./prompts.js";
import { handleLingualToolCall, listLingualTools } from "./tools.js";

export * from "./config.js";

export function createLingualMcpServer(options: McpServerOptions = {}): Server {
  const readDisk = (): Partial<LingualConfig> => options.diskConfig ?? loadUserLingualConfig();

  const server = new Server(
    { name: "lingual-mcp", version: PKG_VERSION },
    { capabilities: { tools: {}, prompts: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: listLingualTools(readDisk()),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    handleLingualToolCall(
      request.params.name,
      request.params.arguments as Record<string, unknown> | undefined,
      readDisk()
    )
  );

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: listLingualPrompts(),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) =>
    getLingualPrompt(
      request.params.name,
      request.params.arguments as Record<string, string> | undefined,
      readDisk()
    )
  );

  return server;
}

export async function runLingualMcpServer(): Promise<void> {
  const server = createLingualMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
