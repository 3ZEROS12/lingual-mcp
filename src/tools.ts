import {
  compileModeSystemPrompt,
  detectScriptLanguage,
  ensureCodeTokensPreserved,
  executeModeRunner,
  sanitizePromptForTranslation,
  translateCore,
  type CustomModeConfig,
  type LingualConfig,
} from "pi-lingual/core";
import {
  REASONING_LEVELS,
  applyModeOverrides,
  modeIds,
  normalizeReasoningArg,
  resolveMcpLlmConfig,
  resolveMode,
} from "./config.js";

function jsonResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export function listLingualTools(disk: Partial<LingualConfig>) {
  const transformIds = modeIds(disk);
  const templateIds = modeIds(disk, ["companion"]);
  return [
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
  ];
}

export async function handleLingualToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  disk: Partial<LingualConfig>
) {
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
      return errorResult(`Unknown loadout or mode: ${loadoutId}. Known ids: ${modeIds(disk).join(", ")}`);
    }

    const runMode = applyModeOverrides(mode, { reasoning, includeVocab });
    const sanitized = sanitizePromptForTranslation(text);
    const inputToTransform = sanitized.distilledText || text;

    if (!llm.configured) {
      return jsonResult({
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
      });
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
        return jsonResult({
          status: "fallback",
          message: "LLM endpoint did not return transformed candidates; returning original input.",
          mode: runMode.id,
          transformed: text,
        });
      }

      const primary = candidates[0];
      const finalTransformed = sanitized.rawPayload
        ? ensureCodeTokensPreserved(sanitized.rawPayload, primary.content)
        : primary.content;

      return jsonResult({
        status: "success",
        mode: runMode.id,
        loadout: loadoutId,
        reasoning: runMode.reasoning ?? "off",
        transformed: finalTransformed,
        explanation: primary.explanation,
        vocab: primary.vocab,
        sourceText: text,
      });
    } catch (err: unknown) {
      return errorResult(`Transformation failed: ${err instanceof Error ? err.message : String(err)}`);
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
      return jsonResult({
        status: "unconfigured_zero_key_fallback",
        message:
          "No external LLM credentials configured (set LINGUAL_ENDPOINT / OPENAI_BASE_URL and LINGUAL_API_KEY / OPENAI_API_KEY). Use compiledSystemPrompt in your host agent.",
        compiledSystemPrompt: compileModeSystemPrompt(runMode ?? ({} as CustomModeConfig), {
          sourceLang,
          targetLang,
          explainLang,
          globalKillList: disk.globalKillList,
        }),
        sourceText: text,
      });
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
        return jsonResult({
          status: "empty",
          message: "No translation generated (input might be pure code or bypassed by shield).",
          sourceText: text,
        });
      }

      return jsonResult({
        status: "success",
        spoken: result.spoken,
        nativeSpoken: result.nativeSpoken,
        written: result.written,
        nativeWritten: result.nativeWritten,
        vocab: result.vocab,
        sourceText: result.original,
      });
    } catch (err: unknown) {
      return errorResult(`Companion mapping failed: ${err instanceof Error ? err.message : String(err)}`);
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
      return errorResult(`Unknown loadout or mode: ${loadoutId}. Known ids: ${modeIds(disk, ["companion"]).join(", ")}`);
    }

    return {
      content: [
        {
          type: "text" as const,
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

  return errorResult(`Unknown tool name: ${name}`);
}
