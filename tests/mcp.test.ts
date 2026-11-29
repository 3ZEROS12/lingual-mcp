import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLingualMcpServer, resolveMcpLlmConfig } from "../src/index.js";

async function connectTestPair() {
  const server = createLingualMcpServer();
  const client = new Client({ name: "test-client", version: "0.1.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { server, client, clientTransport, serverTransport };
}

test("MCP: lists tools and prompts through real InMemoryTransport", async () => {
  const { client, server } = await connectTestPair();
  try {
    const toolsRes = await client.listTools();
    const toolNames = toolsRes.tools.map((t) => t.name);
    assert.deepEqual(toolNames.sort(), [
      "lingual_bilingual_companion",
      "lingual_prompt_template",
      "lingual_transform_spec",
    ]);

    const promptsRes = await client.listPrompts();
    const promptNames = promptsRes.prompts.map((p) => p.name);
    assert.deepEqual(promptNames.sort(), ["conventional_commit", "spec_prompt"]);

    const transformTool = toolsRes.tools.find((t) => t.name === "lingual_transform_spec");
    assert.ok(transformTool);
    const loadoutProp = transformTool.inputSchema.properties?.loadout;
    assert.ok(loadoutProp);
    const loadoutEnum: unknown = "enum" in loadoutProp ? loadoutProp.enum : undefined;
    assert.ok(Array.isArray(loadoutEnum));
    assert.ok(loadoutEnum.includes("direct"));
    assert.ok(!loadoutEnum.includes("live-flow"));

    const templateTool = toolsRes.tools.find((t) => t.name === "lingual_prompt_template");
    assert.ok(templateTool);
    const templateProp = templateTool.inputSchema.properties?.loadout;
    assert.ok(templateProp);
    const templateEnum: unknown = "enum" in templateProp ? templateProp.enum : undefined;
    assert.ok(Array.isArray(templateEnum));
    assert.ok(templateEnum.includes("direct"));
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP: lingual_prompt_template generates prompt rules with zero external API keys", async () => {
  const { client, server } = await connectTestPair();
  try {
    const companionRes: any = await client.callTool({
      name: "lingual_prompt_template",
      arguments: { loadout: "companion", sourceLang: "zh", targetLang: "en" },
    });
    assert.equal(companionRes.isError, undefined);
    assert.ok(companionRes.content[0].text.includes("JSON"));

    const specRes: any = await client.callTool({
      name: "lingual_prompt_template",
      arguments: { loadout: "spec", sourceLang: "zh", targetLang: "en" },
    });
    assert.equal(specRes.isError, undefined);
    assert.ok(specRes.content[0].text.includes("JSON"));
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP: resolveMcpLlmConfig never hardcodes proprietary local gateways for unconfigured users", () => {
  const unconfigured = resolveMcpLlmConfig({}, {});
  assert.equal(unconfigured.configured, false);

  const loopback = resolveMcpLlmConfig({}, { LINGUAL_ENDPOINT: "http://127.0.0.1:3425/v1" });
  assert.equal(loopback.configured, true);
  assert.equal(loopback.endpoint, "http://127.0.0.1:3425/v1/chat/completions");
  assert.equal(loopback.apiKey, "local");

  const cloud = resolveMcpLlmConfig({}, { OPENAI_API_KEY: "sk-test" });
  assert.equal(cloud.configured, true);
  assert.equal(cloud.endpoint, "https://api.openai.com/v1/chat/completions");
});

test("MCP: unconfigured lingual_transform_spec returns clean zero-key compiledSystemPrompt fallback", async () => {
  const prevEndpoint = process.env.LINGUAL_ENDPOINT;
  const prevBase = process.env.OPENAI_BASE_URL;
  const prevKey = process.env.LINGUAL_API_KEY;
  const prevOpenAiKey = process.env.OPENAI_API_KEY;
  delete process.env.LINGUAL_ENDPOINT;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.LINGUAL_API_KEY;
  delete process.env.OPENAI_API_KEY;

  const { client, server } = await connectTestPair();
  try {
    const res: any = await client.callTool({
      name: "lingual_transform_spec",
      arguments: { text: "修复 src/auth.ts 的 token 过期判断", loadout: "spec" },
    });
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.status, "unconfigured_zero_key_fallback");
    assert.ok(parsed.compiledSystemPrompt.includes("JSON"));
    assert.ok(parsed.distilledInput.includes("src/auth.ts"));
  } finally {
    if (prevEndpoint !== undefined) process.env.LINGUAL_ENDPOINT = prevEndpoint;
    if (prevBase !== undefined) process.env.OPENAI_BASE_URL = prevBase;
    if (prevKey !== undefined) process.env.LINGUAL_API_KEY = prevKey;
    if (prevOpenAiKey !== undefined) process.env.OPENAI_API_KEY = prevOpenAiKey;
    await client.close();
    await server.close();
  }
});

test("MCP: prompts/get returns valid messages for spec_prompt and conventional_commit", async () => {
  const { client, server } = await connectTestPair();
  try {
    const specPrompt = await client.getPrompt({
      name: "spec_prompt",
      arguments: { raw_idea: "优化用户登录重构" },
    });
    assert.ok(specPrompt.messages.length > 0);
    assert.ok(String((specPrompt.messages[0].content as any).text).includes("优化用户登录重构"));

    const commitPrompt = await client.getPrompt({
      name: "conventional_commit",
      arguments: { changes_summary: "修复 token 过期没有重定向的问题" },
    });
    assert.ok(commitPrompt.messages.length > 0);
    assert.ok(String((commitPrompt.messages[0].content as any).text).includes("修复 token 过期没有重定向的问题"));
  } finally {
    await client.close();
    await server.close();
  }
});
