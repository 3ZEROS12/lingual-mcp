# lingual-mcp

Universal Model Context Protocol (MCP) server powered by [`pi-lingual`](https://github.com/3ZEROS12/pi-lingual) (`pi-lingual/core`).

Works with **Claude Code**, **Claude Desktop**, **Cursor**, **Windsurf**, **Cline**, and any MCP client — with both **Zero-Key Template Mode** (no API key needed) and **Direct Endpoint Mode** (`OPENAI_BASE_URL` / `LINGUAL_ENDPOINT`).

## Quick Setup

Not published to npm yet, so point the client at this checkout (the built `dist/` is produced by `npm run build`):

```json
{
  "mcpServers": {
    "lingual": {
      "command": "node",
      "args": ["D:/Workspace/projects/active/lingual-mcp/bin/lingual-mcp.js"]
    }
  }
}
```

Once the package is on npm, the same entry collapses to `"command": "npx", "args": ["-y", "lingual-mcp"]`.

Verify a local build before wiring it up:

```bash
npm install && npm run check   # typecheck + MCP protocol tests
```

### Tools and Prompts

| Kind | Name | Arguments | Purpose |
| :--- | :--- | :--- | :--- |
| tool | `lingual_transform_spec` | `text`, `loadout` (`spec` / `commit` / `oss` / `yap` / `direct`), `sourceLang?`, `targetLang?` | Turns messy native-language thought into a structured spec, a Conventional Commit, maintainer peer comms, a dense tech post, or a direct technical-English rewrite, leaving code blocks and stack traces untouched. |
| tool | `lingual_bilingual_companion` | `text`, `sourceLang?`, `targetLang?` | Dual-register phrasing (spoken vs. written), native nuance, and key vocabulary callouts. |
| tool | `lingual_prompt_template` | `loadout`, `sourceLang?`, `targetLang?` | Zero-key mode: returns the compiled system prompt and few-shot rules for a loadout so the host agent executes it with its own model. |
| prompt | `spec_prompt` | `raw_idea`, `source_lang?`, `target_lang?` | Reusable prompt that structures a raw idea into a specification. |
| prompt | `conventional_commit` | `changes_summary`, `source_lang?`, `target_lang?` | Reusable prompt that turns a change summary into a Conventional Commit message. |

### Optional Environment Variables (for server-side LLM execution)

| Variable | Description |
| :--- | :--- |
| `LINGUAL_ENDPOINT` / `OPENAI_BASE_URL` | OpenAI-compatible base URL (e.g. `https://api.openai.com/v1` or `http://127.0.0.1:3425/v1`) |
| `LINGUAL_API_KEY` / `OPENAI_API_KEY` | API key (loopback endpoints default to `"local"` if omitted) |
| `LINGUAL_MODEL` / `OPENAI_MODEL` | Model ID (default: `gpt-4o-mini`) |

If no external credentials are set, `lingual_prompt_template`, MCP `prompts` (`spec_prompt`, `conventional_commit`), and the `unconfigured_zero_key_fallback` mode still work out of the box using your host agent's own LLM.
