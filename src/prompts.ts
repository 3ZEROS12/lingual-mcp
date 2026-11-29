import { compileModeSystemPrompt, type LingualConfig } from "pi-lingual/core";
import { resolveMode } from "./config.js";

export function listLingualPrompts() {
  return [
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
  ];
}

export function getLingualPrompt(
  name: string,
  args: Record<string, string> | undefined,
  disk: Partial<LingualConfig>
) {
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
      messages: [{ role: "user" as const, content: { type: "text" as const, text: `${sys}\n\nTask to structure:\n${idea}` } }],
    };
  }

  if (name === "conventional_commit") {
    const summary = args?.changes_summary || "";
    const sys = compile("commit");
    if (!sys) throw new Error("Commit mode is unavailable");
    return {
      description: "Transform change summary into Conventional Commit",
      messages: [{ role: "user" as const, content: { type: "text" as const, text: `${sys}\n\nChanges to commit:\n${summary}` } }],
    };
  }

  throw new Error(`Prompt not found: ${name}`);
}
