#!/usr/bin/env node

import { runLingualMcpServer } from "../dist/index.js";

runLingualMcpServer().catch((error) => {
  console.error("Fatal error running Lingual MCP Server:", error);
  process.exit(1);
});
