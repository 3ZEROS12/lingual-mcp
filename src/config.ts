import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getPresetLoadout,
  type CustomModeConfig,
  type LingualConfig,
  type PromptSlotConfig,
  type ReasoningEffort,
} from "pi-lingual/core";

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

export const REASONING_LEVELS: readonly ReasoningEffort[] = ["off", "minimal", "low", "medium", "high"];
export const PRESET_IDS = ["spec", "commit", "oss", "yap", "direct"] as const;

function resolveManifestVersion(): string {
  const candidates: string[] = [];
  if (typeof __dirname === "string") {
    candidates.push(path.resolve(__dirname, "../package.json"));
  }
  if (typeof import.meta?.url === "string" && import.meta.url) {
    candidates.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json"));
  }
  candidates.push(path.resolve(process.cwd(), "package.json"));

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const manifest = JSON.parse(fs.readFileSync(candidate, "utf-8")) as { version?: unknown };
      if (typeof manifest.version === "string" && manifest.version.trim()) {
        return manifest.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return "0.1.1";
}

export const PKG_VERSION = resolveManifestVersion();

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

export function modeIds(disk: Partial<LingualConfig>, extra: readonly string[] = []): string[] {
  const custom = (disk.modes || []).filter((mode) => mode.enabled !== false).map((mode) => mode.id);
  return Array.from(new Set<string>([...extra, ...PRESET_IDS, ...custom]));
}
