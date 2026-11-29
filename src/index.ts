import { createRequire } from "node:module";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  translateCore,
  executeModeRunner,
  compileModeSystemPrompt,
  loadUserLingualConfig,
  getPresetLoadout,
  sanitizePromptForTranslation,
  ensureCodeTokensPreserved,
  detectScriptLanguage,
  type CustomModeConfig,
  type LingualConfig,
  type PromptSlotConfig,
  type ReasoningEffort,
} from "pi-lingual/core";

const require = createRequire(import.meta.url);
// CJS JSON module: the shape is the package manifest this file ships in.
const manifest = require("../package.json") as { version?: string };
/** Report the manifest version so the protocol handshake never drifts from the package. */
const PKG_VERSION = typeof manifest.version === "string" ? manifest.version : "0.0.0";

const REASONING_LEVELS: readonly ReasoningEffort[] = ["off", "minimal", "low", "medium", "high"];
const PRESET_IDS = ["spec", "commit", "oss", "yap", "direct"] as const;

export interface McpServerOptions {
  /** Replaces the on-disk `lingual.json` snapshot; tests and embedders pin their own config. */
  diskConfig?: Partial<LingualConfig>;
}

export interface ResolvedMcpLlmConfig {
  configured: boolean;
  endpoint?: string;
  apiKey?: string;
  model?: string;
}

function isLoopbackUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

export function resolveMcpLlmConfig(
  diskConfig: Partial<LingualConfig>,
  env: NodeJS.ProcessEnv = process.env
): ResolvedMcpLlmConfig {
  const rawEndpoint = env.LINGUAL_ENDPOINT || env.OPENAI_BASE_URL || diskConfig.endpoint;
  const rawApiKey = env.LINGUAL_API_KEY || env.OPENAI_API_KEY || diskConfig.apiKey;
  const rawModel = env.LINGUAL_MODEL || env.OPENAI_MODEL || diskConfig.model;

  if (!rawEndpoint && !rawApiKey) {
    return { configured: false };
  }

  const base = (rawEndpoint || "https://api.openai.com/v1").replace(/\/+$/, "");
  const endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  const apiKey = rawApiKey || (isLoopbackUrl(endpoint) ? "local" : undefined);

  if (!apiKey) {
    return { configured: false };
  }

  return {
    configured: true,
    endpoint,
    apiKey,
    model: rawModel || "gpt-4o-mini",
  };
}

export function normalizeReasoningArg(raw: unknown): ReasoningEffort | undefined {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (REASONING_LEVELS as readonly string[]).includes(value) ? (value as ReasoningEffort) : undefined;
}

/** Resolves a preset, a factory mode, or a user mode declared in `lingual.json`. */
export function resolveMode(
  id: string,
  sourceLang: string,
  explainLang: string,
  custom?: CustomModeConfig[]
): CustomModeConfig | null {
  const wanted = (id || "").trim().toLowerCase();
  if (!wanted) return null;
  const userMode = (custom || []).find((mode) => mode.id.toLowerCase() === wanted && mode.enabled !== false);
  if (userMode) return userMode;
  return getPresetLoadout(wanted, sourceLang, explainLang);
}

export function stripVocabSlots(slots?: PromptSlotConfig[]): PromptSlotConfig[] | undefined {
  return slots ? slots.filter((slot) => slot.role !== "vocab") : slots;
}

/** An explicit request-level reasoning level wins over the level a mode pins. */
export function applyModeOverrides(
  mode: CustomModeConfig,
  options: { reasoning?: ReasoningEffort; includeVocab?: boolean }
): CustomModeConfig {
  const next: CustomModeConfig = { ...mode };
  if (options.reasoning) next.reasoning = options.reasoning;
  if (options.includeVocab === false) {
    next.vocab = false;
    next.slots = stripVocabSlots(next.slots);
  }
  return next;
}

function modeIds(disk: Partial<LingualConfig>, extra: readonly string[] = []): string[] {
  const custom = (disk.modes || []).filter((mode) => mode.enabled !== false).map((mode) => mode.id);
  return Array.from(new Set<string>([...extra, ...PRESET_IDS, ...custom]));
}

export function createLingualMcpServer(options: McpServerOptions = {}): Server {
  const readDisk = (): Partial<LingualConfig> => options.diskConfig ?? loadUserLingualConfig();

  const server = new Server(
    {
      name: "lingual-mcp",
      version: PKG_VERSION,
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const disk = readDisk();
    const transformIds = modeIds(disk);
    const templateIds = modeIds(disk, ["companion"]);
    return {
      tools: [
        {
          name: "lingual_transform_spec",
          description:
            "Transform messy native-language thoughts or instructions into crisp, structured engineering specifications, conventional commits, or OSS maintainer peer comms while keeping code blocks & stack traces 100% untouched. Accepts any preset id or a mode id declared in ~/.pi/agent/lingual.json.",
          inputSchema: {
            type: "object",
            properties: {
              text: {
                type: "string",
                description: "The raw thought, feature requirement, issue draft, or commit message in any language.",
              },
              loadout: {
                type: "string",
                enum: transformIds,
                description:
                  "Preset loadout: 'spec' (structured engineering specification), 'commit' (conventional commit <=72 chars), 'oss' (maintainer peer issue/PR feedback), 'yap' (high-density tech post for X/HN), 'direct' (clean technical English, code blocks and stack traces intact), or any custom mode id from lingual.json. Default: 'spec'.",
                default: "spec",
              },
              sourceLang: {
                type: "string",
                description: "Source language code (e.g. 'zh', 'ja', 'en', 'es'). Auto-detected if omitted.",
              },
              targetLang: {
                type: "string",
                description: "Target language code (e.g. 'en', 'ja', 'zh'). Default: 'en'.",
                default: "en",
              },
              reasoning: {
                type: "string",
                enum: REASONING_LEVELS,
                description:
                  "Thinking effort for this call. Overrides the mode's pinned level (spec pins 'low', the rest pin 'off').",
              },
              context: {
                type: "string",
                description:
                  "Extra context for context-aware modes, such as a staged git diff for 'commit' or the previous agent turn.",
              },
              includeVocab: {
                type: "boolean",
                description: "Set false to drop the vocabulary slot from the prompt and the response. Default: true.",
                default: true,
              },
            },
            required: ["text"],
          },
        },
        {
          name: "lingual_bilingual_companion",
          description:
            "Generate dual-register phrasing (Spoken for Slack/standups vs. Written for RFCs/PRs), native nuance meanings, and key vocabulary highlights for any technical expression or thought.",
          inputSchema: {
            type: "object",
            properties: {
              text: {
                type: "string",
                description: "The natural language text or expression to unpack into technical dual-registers.",
              },
              sourceLang: {
                type: "string",
                description: "Source language code (e.g. 'zh', 'ja'). Auto-detected if omitted.",
              },
              targetLang: {
                type: "string",
                description: "Target language code (e.g. 'en', 'ja'). Default: 'en'.",
                default: "en",
              },
              reasoning: {
                type: "string",
                enum: REASONING_LEVELS,
                description: "Thinking effort for this call. Defaults to the companion mode's level ('off').",
              },
              includeVocab: {
                type: "boolean",
                description: "Set false to drop the vocabulary slot from the prompt and the response. Default: true.",
                default: true,
              },
            },
            required: ["text"],
          },
        },
        {
          name: "lingual_prompt_template",
          description:
            "Zero-key mode: extract the exact compiled system prompt and few-shot rules for any Lingual mode so the host agent can execute it directly without external API credentials. Custom modes from lingual.json are accepted.",
          inputSchema: {
            type: "object",
            properties: {
              loadout: {
                type: "string",
                enum: templateIds,
                description: "Target mode or loadout id: any preset, 'companion', or a custom mode id from lingual.json.",
                default: "spec",
              },
              sourceLang: {
                type: "string",
                description: "Source language code (e.g. 'zh', 'ja', 'en'). Default: 'zh'.",
                default: "zh",
              },
              targetLang: {
                type: "string",
                description: "Target language code (e.g. 'en', 'ja'). Default: 'en'.",
                default: "en",
              },
              includeVocab: {
                type: "boolean",
                description: "Set false to drop the vocabulary slot from the compiled prompt. Default: true.",
                default: true,
              },
            },
            required: ["loadout"],
          },
        },
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const disk = readDisk();
    const llm = resolveMcpLlmConfig(disk);

    if (name === "lingual_transform_spec") {
      const text = String(args?.text || "");
      const loadoutId = String(args?.loadout || "spec");
      const targetLang = String(args?.targetLang || "en");
      const sourceLang = args?.sourceLang
        ? String(args.sourceLang)
        : detectScriptLanguage(text) || disk.sourceLang || "zh";
      const explainLang = disk.explainLang || sourceLang;
      const reasoning = normalizeReasoningArg(args?.reasoning);
      const includeVocab = args?.includeVocab !== false;
      const context = typeof args?.context === "string" && args.context.trim() ? args.context.trim() : undefined;

      const mode = resolveMode(loadoutId, sourceLang, explainLang, disk.modes);
      if (!mode) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown loadout or mode: ${loadoutId}. Known ids: ${modeIds(disk).join(", ")}`,
            },
          ],
        };
      }

      const runMode = applyModeOverrides(mode, { reasoning, includeVocab });
      const sanitized = sanitizePromptForTranslation(text);
      const inputToTransform = sanitized.distilledText || text;

      if (!llm.configured) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "unconfigured_zero_key_fallback",
                  message:
                    "No external LLM credentials configured (set LINGUAL_ENDPOINT / OPENAI_BASE_URL and LINGUAL_API_KEY / OPENAI_API_KEY, or configure ~/.pi/agent/lingual.json). Use the compiledSystemPrompt below directly in your host agent.",
                  mode: runMode.id,
                  reasoning: runMode.reasoning ?? "off",
                  distilledInput: inputToTransform,
                  compiledSystemPrompt: compileModeSystemPrompt(runMode, {
                    sourceLang,
                    targetLang,
                    explainLang,
                    globalKillList: disk.globalKillList,
                    extraContext: context,
                  }),
                },
                null,
                2
              ),
            },
          ],
        };
      }

      try {
        const candidates = await executeModeRunner(inputToTransform, runMode, {
          endpoint: llm.endpoint,
          apiKey: llm.apiKey,
          model: llm.model,
          sourceLang,
          targetLang,
          explainLang,
          globalKillList: disk.globalKillList,
          extraContext: context,
          reasoning,
        });

        if (!candidates || candidates.length === 0) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "fallback",
                    message: "LLM endpoint did not return transformed candidates; returning original input.",
                    mode: runMode.id,
                    transformed: text,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const primary = candidates[0];
        const finalTransformed = sanitized.rawPayload
          ? ensureCodeTokensPreserved(sanitized.rawPayload, primary.content)
          : primary.content;

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "success",
                  mode: runMode.id,
                  loadout: loadoutId,
                  reasoning: runMode.reasoning ?? "off",
                  transformed: finalTransformed,
                  explanation: primary.explanation,
                  vocab: primary.vocab,
                  sourceText: text,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: "text", text: `Transformation failed: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    }

    if (name === "lingual_bilingual_companion") {
      const text = String(args?.text || "");
      const targetLang = String(args?.targetLang || "en");
      const sourceLang = args?.sourceLang
        ? String(args.sourceLang)
        : detectScriptLanguage(text) || disk.sourceLang || "zh";
      const explainLang = disk.explainLang || sourceLang;
      const reasoning = normalizeReasoningArg(args?.reasoning);
      const includeVocab = args?.includeVocab !== false;

      const companion = resolveMode("companion", sourceLang, explainLang, disk.modes);
      const runMode = companion ? applyModeOverrides(companion, { reasoning, includeVocab }) : null;

      if (!llm.configured) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "unconfigured_zero_key_fallback",
                  message:
                    "No external LLM credentials configured (set LINGUAL_ENDPOINT / OPENAI_BASE_URL and LINGUAL_API_KEY / OPENAI_API_KEY). Use compiledSystemPrompt in your host agent.",
                  compiledSystemPrompt: compileModeSystemPrompt(runMode ?? {} as CustomModeConfig, {
                    sourceLang,
                    targetLang,
                    explainLang,
                    globalKillList: disk.globalKillList,
                  }),
                  sourceText: text,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      try {
        const result = await translateCore(text, {
          endpoint: llm.endpoint,
          apiKey: llm.apiKey,
          model: llm.model,
          sourceLang,
          targetLang,
          explainLang,
          slots: runMode?.slots,
          killList: runMode?.killList,
          globalKillList: disk.globalKillList,
          reasoning: reasoning ?? runMode?.reasoning,
        });

        if (!result) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    status: "empty",
                    message: "No translation generated (input might be pure code or bypassed by shield).",
                    sourceText: text,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  status: "success",
                  spoken: result.spoken,
                  nativeSpoken: result.nativeSpoken,
                  written: result.written,
                  nativeWritten: result.nativeWritten,
                  vocab: result.vocab,
                  sourceText: result.original,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err: unknown) {
        return {
          isError: true,
          content: [{ type: "text", text: `Companion mapping failed: ${err instanceof Error ? err.message : String(err)}` }],
        };
      }
    }

    if (name === "lingual_prompt_template") {
      const loadoutId = String(args?.loadout || "spec");
      const sourceLang = String(args?.sourceLang || "zh");
      const targetLang = String(args?.targetLang || "en");
      const explainLang = disk.explainLang || sourceLang;
      const includeVocab = args?.includeVocab !== false;

      const mode = resolveMode(loadoutId, sourceLang, explainLang, disk.modes);
      if (!mode) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown loadout or mode: ${loadoutId}. Known ids: ${modeIds(disk, ["companion"]).join(", ")}`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: compileModeSystemPrompt(applyModeOverrides(mode, { includeVocab }), {
              sourceLang,
              targetLang,
              explainLang,
              globalKillList: disk.globalKillList,
            }),
          },
        ],
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool name: ${name}` }],
    };
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return {
      prompts: [
        {
          name: "spec_prompt",
          description: "Structure raw developer instructions into a rigorous technical specification.",
          arguments: [
            { name: "raw_idea", description: "The raw thought or instruction to structure.", required: true },
            { name: "source_lang", description: "Optional source language code (default: auto/zh).", required: false },
            { name: "target_lang", description: "Optional target language code (default: en).", required: false },
          ],
        },
        {
          name: "conventional_commit",
          description: "Dehydrate plain explanation into a Conventional Commit (first line <= 72 chars).",
          arguments: [
            { name: "changes_summary", description: "Description of what was changed and why.", required: true },
            { name: "source_lang", description: "Optional source language code (default: auto/zh).", required: false },
            { name: "target_lang", description: "Optional target language code (default: en).", required: false },
          ],
        },
      ],
    };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const disk = readDisk();
    const sourceLang = args?.source_lang || disk.sourceLang || "zh";
    const targetLang = args?.target_lang || "en";
    const explainLang = disk.explainLang || sourceLang;
    const compile = (modeId: string): string | null => {
      const mode = resolveMode(modeId, sourceLang, explainLang, disk.modes);
      return mode
        ? compileModeSystemPrompt(mode, { sourceLang, targetLang, explainLang, globalKillList: disk.globalKillList })
        : null;
    };

    if (name === "spec_prompt") {
      const idea = args?.raw_idea || "";
      const sys = compile("spec");
      if (!sys) throw new Error("Spec mode is unavailable");
      return {
        description: "Transform idea into an engineering specification",
        messages: [
          { role: "user", content: { type: "text", text: `${sys}\n\nTask to structure:\n${idea}` } },
        ],
      };
    }
    if (name === "conventional_commit") {
      const summary = args?.changes_summary || "";
      const sys = compile("commit");
      if (!sys) throw new Error("Commit mode is unavailable");
      return {
        description: "Transform change summary into Conventional Commit",
        messages: [
          { role: "user", content: { type: "text", text: `${sys}\n\nChanges to commit:\n${summary}` } },
        ],
      };
    }
    throw new Error(`Prompt not found: ${name}`);
  });

  return server;
}

export async function runLingualMcpServer(): Promise<void> {
  const server = createLingualMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
