# LINGUAL-MCP AGENTS FIRMWARE

- **Role**: Minimal Model Context Protocol bridge exposing `pi-lingual/core` tools (`lingual_transform_spec`, `lingual_bilingual_companion`, `lingual_prompt_template`) and prompts (`spec_prompt`, `conventional_commit`) over stdio.
- **Module layout**: `src/config.ts` (credentials/mode resolution), `src/tools.ts`, `src/prompts.ts`, `src/index.ts` (server bootstrap).
- **Guardrails**: Never hardcode private localhost endpoints as fallback; fall back cleanly to zero-key `compiledSystemPrompt` when unconfigured; stay minimal without duplicating `pi-lingual` engine logic.
- **Verification**: `npm run check` (`tsc --noEmit` + `tsup` build + `tsx --test`).
