# opencode-cloudflare

Pi extension that exposes OpenCode's Cloudflare-hosted gateway as a single provider:

- provider: `opencode.cloudflare.dev`

It supports:

- native Pi `/login`
- importing existing OpenCode auth from `~/.local/share/opencode/auth.json`
- routed Anthropic / OpenAI / Google / xAI / Workers AI access through `https://opencode.cloudflare.dev`
- both the legacy `workers-ai` and current `cloudflare-workers-ai` gateway catalog identifiers
- gateway whitelist/blacklist restrictions (model metadata overrides do not form an allowlist)
- current coding/chat models and fast/flex aliases from the locally installed `opencode models --verbose` catalog, when available
- Cloudflare Auto routing through the gateway's `cf` configuration
- Grok 4.6 and 4.7 selection with text/image input and the published 500,000-token context/output limits

## Usage

With this extension loaded:

```sh
pi -e ./home/.pi/agent/extensions/opencode-cloudflare --list-models opencode.cloudflare.dev
```

Interactive login:

```text
/login
# choose: OpenCode Cloudflare
```

Reuse an existing OpenCode login:

```sh
opencode auth login https://opencode.cloudflare.dev
pi -e ./home/.pi/agent/extensions/opencode-cloudflare --list-models opencode.cloudflare.dev
```

Optional explicit env override:

```sh
export OPENCODE_CLOUDFLARE_TOKEN=...
```

Optional auth file override via environment variable:

```sh
export OPENCODE_CLOUDFLARE_AUTH_FILE=/path/to/auth.json
```

This is used for token import/fallback. If unset, the extension looks in:

- `$XDG_DATA_HOME/opencode/auth.json`
- `~/.local/share/opencode/auth.json`

## Commands

- `/opencode-cf-status` — show Pi/OpenCode auth status and catalog counts
- `/opencode-cf-sync-auth` — reload Pi so the current OpenCode token fallback is re-read
- `/opencode-cf-doctor` — refetch `.well-known/opencode` and validate the extension state

## Example prompts

Workers AI:

```sh
pi -e ./home/.pi/agent/extensions/opencode-cloudflare -p --provider opencode.cloudflare.dev --model @cf/moonshotai/kimi-k2.5 "Reply with exactly: ok"
```

OpenAI:

```sh
pi -e ./home/.pi/agent/extensions/opencode-cloudflare -p --provider opencode.cloudflare.dev --model gpt-4o "Reply with exactly: ok"
```

Anthropic:

```sh
pi -e ./home/.pi/agent/extensions/opencode-cloudflare -p --provider opencode.cloudflare.dev --model claude-sonnet-4-5 "Reply with exactly: ok"
```

Google:

```sh
pi -e ./home/.pi/agent/extensions/opencode-cloudflare -p --provider opencode.cloudflare.dev --model gemini-2.5-flash "Reply with exactly: ok"
```

## Notes

- The extension uses a single custom Pi API (`opencode-cloudflare`) and dispatches each request to the appropriate built-in Pi streamer.
- The xAI catalog includes explicit fallbacks for recent Grok releases when Pi's bundled catalog lags OpenCode. Grok 4.6/4.7 metadata was checked against OpenCode 1.18.35's refreshed catalog. Their fallback costs use its base rates (USD per million tokens); the higher rates above 200,000 input tokens are not represented by this extension's flat cost fields. Catalog visibility does not prove gateway inference access. No `fast` service tier is enabled by adding a model.
- The local OpenCode catalog supplements Pi's built-in catalog with text-output, tool-capable models. Audio, video, image-only, embedding and live-only endpoints are not coding chat models and are not added to `/model` by this supplement. Alias request IDs, speed/service tier and published base rates are preserved.
- Anthropic gateway requests use top-level effort and omit fallback models: the current gateway rejects per-message effort and the fallback field.
- Catalog visibility is not inference proof: upstream policy can deny a route, and Workers AI may advertise a model that is not deployed yet. Hello-world tests should report these as unavailable rather than claiming full access.
- Catalog changes apply on a new Pi process or `/reload`. Leave an active goal alone until its owner has checkpointed it.
- If you refresh your OpenCode token outside of Pi while Pi is already running, use `/reload` so Pi refreshes its cached fallback token command.
- The gateway auth flow is allowlisted to `https://opencode.cloudflare.dev` only.
