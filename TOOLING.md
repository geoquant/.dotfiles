# Personal agent stack

## Personal-machine parity (2026-11-07)

Rex configuration, theme, installer/update path, and skill are already tracked. Current Rex config/Lua/Mac settings docs and installed Workspace keys were audited; `rex config check` passed (65 bindings). No documented replacement for the Mac preferences importer was found.

Now included: pinned t3dotgg/tstack (including council), the existing Pi-adapted pstack package with all 52 skills, and portable UI defaults. Bootstrap merges missing defaults without overwriting provider/model choices or existing settings. No private work model roster is published.

On the personal Mac:

```sh
cd ~/.dotfiles
git pull --ff-only
./dot stow
agent-tooling sync
cd ~/.pi && npm ci
agent-tooling doctor
```

On a fresh Mac use `./dot init` first. Preserve and compare any existing pstack directory if stow reports conflicts; do not force adoption. Start a fresh Pi session afterward. Use Pi `/login` and `/model` to select an accessible provider, then `/skill:setup-pstack` to configure role models. Work gateway access is not guaranteed on a personal machine.

Credentials, `auth.json`, live settings, MCP authentication, sessions, private model overlays, paid/private skills, and service state are deliberately excluded. Sign into services separately. MCP servers still require their executables and authentication (for example OrbStack for GitHub search); Computer tools run `cua-driver mcp` (Homebrew cask `cuadriver`) and need macOS permissions: run `cua-driver permissions grant` once. Stratus team skills load only inside Stratus and its worktrees, through `home/.pi/agent/extensions/repo-opencode-skills.ts`, instead of being linked into `~/.agents/skills`. Work-only Jira is not portable without its separate setup. No new agents, watches, or loops start during bootstrap.

The stack is installed locally and reproduced from this repository. Live Pi
settings, models, credentials, memory and Muster state remain machine-local.

| Layer | Upstream / local integration |
| --- | --- |
| Pi | `@earendil-works/pi-coding-agent`; npm extension workspace under `home/.pi` |
| Herdr | Homebrew `herdr`; existing sessions are never restarted automatically |
| Time | `joelhooks/pi-until`; session watches and recurring wakes |
| Hands | `joelhooks/pi-bellwether`; direct Herdr tools and bounded watches |
| Messaging | `nicobailon/pi-intercom`; session-to-session asks and handovers |
| Floor | `joelhooks/rat-stack`; separate reference/template checkout, scoped Node/pnpm |
| Matt Pocock | Engineering + productivity skills; current source revision and fork mode in `skill-sources.json` |
| Lauren Tan | Brainmaxxing memory loop, Noodle CLI skill, How, behavior-verification fork |

## Claude subscription in Pi and OpenCode (2026-11-07)

Both harnesses reach Claude Pro/Max through the official Claude Code CLI
running locally, so neither stores Claude credentials and usage counts against
the normal subscription quota. Claude Code is the `claude-code` cask in
`packages/bundle`; sign in once with `claude auth login`.

- **Pi:** `git:github.com/earendil-works/pi-claude-code` (in `pi-packages.txt`)
  adds the "Claude Code Subscription (Experimental)" provider. Pick it in
  `/model`; `/claude-code-status` checks install and login. It refuses to run
  when an Anthropic API key, proxy, or Bedrock/Vertex/Foundry override is in
  the environment. Pi's own `anthropic` provider and `/login` are separate and
  do not use the subscription. The OpenCode provider and default model are
  unchanged.
- **OpenCode:** 2.2.3+ ships a built-in Claude Agent provider. Run
  `opencode upgrade`, then `/connect` → Claude Agent (or
  `opencode auth login claude-agent`), then `/models`. Effort variants look
  like `claude-agent/opus#high`. Claude Code needs 2.1.248+ (`claude update`).
  No `opencode.jsonc` change is required.

`agent-tooling doctor` reports Claude Code's version and warns if it is not
logged in. Anthropic has not published a separate policy statement on these
integrations; billing for `claude -p`/Agent SDK use may change.

## Local Jira tool

The global `jira` Pi tool wraps the installed authenticated CLI at
`~/.local/bin/jira` (fallback `~/dev/me/jira/jira`). It loads from
`home/.pi/agent/extensions/jira.ts` for every normal Pi session, including agents
launched outside Stratus. Existing sessions need `/reload`; sessions launched
with extensions disabled cannot load it.

Use `jira` first for ticket inspection, boards, creation, assignment and status
transitions. Authentication belongs to the CLI; a separate REST or MCP probe does
not establish that the local CLI is unavailable. Tool output redacts Access tokens,
passes arguments without a shell, and does not retry mutations automatically.

Verify the tool and standard global discovery with:
`cd home/.pi && node --import tsx --test agent/extensions/tests/jira.test.ts`.

## GitHub search through OrbStack

The user-level Pi MCP configuration in `home/.pi/agent/mcp.json` runs the pinned
GitHub MCP image through OrbStack's Docker context. It exposes only `search_code`
and `search_repositories`, with `GITHUB_READ_ONLY=1`. Credentials are resolved by
the existing command in the MCP configuration, not copied into container images.

Containers are session-owned stdio servers launched with `docker run -i --rm`.
They start when Pi connects and disappear on disconnect; an empty OrbStack
container list between sessions is normal. Keep OrbStack running and the
`orbstack` Docker context selected. No persistent container or published port is
required. Verify discovery with `pi mcp list`; its overall exit status may also
reflect unrelated servers that need authentication. Existing Pi sessions need an
MCP reconnect or `/reload` to pick up changes, at a safe checkpoint rather than
while a goal is working.

## Global goal safety

`home/.pi/agent/extensions/goal-safety/` loads in every normal personal Pi
session. It silently discards paused/stale goal continuations, stops automatic
no-progress loops, and reserves a conservative USD 100 per-goal budget across
sessions and restarts. Terminal stops abort the task; they never mark it complete.
Already-running sessions require `/reload` or restart. Disabled extensions bypass
this local policy and are not a supported way to run budgeted tasks.

Unknown pricing and unmetered delegated/model-powered tools fail closed. The
current allowlist also blocks codemode and external tools without budget adapters;
this intentionally trades functionality for safety. Arbitrary shell programs and
incorrect provider billing cannot be secured by a local extension alone. A
billing-side quota or mandatory gateway is required for an unconditional financial
guarantee. See `home/.pi/agent/extensions/goal-safety/README.md` for the exact
coverage, persistent ledger, and validation command. Do not erase a stopped goal's
ledger to resume the same task.

## Bootstrap and update

```sh
./dot init                 # Homebrew tools, stow, install Pi and reconcile packages
agent-tooling sync          # install missing packages, refresh reference repositories
agent-tooling doctor        # versions, packages, source revisions, Herdr restart status
dot update                  # upgrade Homebrew and Pi; restow and reconcile this stack
```

Package sources are in `home/.config/agent-tooling/pi-packages.txt`. The sync
command adds missing entries without replacing existing Pi settings or package
filters. Source repositories live outside stowed directories at
`~/.local/share/agent-tooling/sources/`. Dirty source checkouts fail closed.

Run `/reload` or start a new Pi session after changing extensions or skills.
A Pi binary upgrade takes effect in a new process. Fish's `pi` function and
`agent-tooling sync` use scoped Node 24.18.0; existing project Node defaults stay
unchanged. Check `herdr status` before
using new server features. Restart Herdr only at a safe time: do not stop a server
from an active pane or assume updating its binary updated the running server.

## Skills: combine and fork

Skills live once in `home/.agents/skills/` and stow to `~/.agents/skills/`.
Do not run a skill installer over these symlinks. Review upstream source diffs,
then merge the canonical copies; `sync` deliberately preserves forks.

Matt's stable engineering/productivity collection is included, not his
`in-progress` or miscellaneous experiments. Existing no-recursion and
user-invocation guards stay intact. `/skill:ask-matt` is the router;
`/skill:setup-matt-pocock-skills` configures an individual project on request.
`matt-pr` avoids the existing Stratus `pr` skill.

Lauren's memory skills are `brain`, `reflect`, `meditate`, `ruminate`, `plan`,
and `lauren-review` (leaving the existing `review` unchanged). They share Pi
portability guidance in `brain/references/pi.md`. `how` explains architecture;
`lauren-verification` adapts the fictional verification example to real drivers.
Its upstream intentionally omits the Atlas driver; this setup does not pretend
that Atlas is an installed product. Source attribution and licenses are tracked
under `home/.config/agent-tooling/` and in the imported skill trees.

## Memory is opt-in and project-local

```sh
cd /path/to/project
agent-tooling brain-init
```

This creates `brain/` from Lauren's public starter vault only if absent. Review
its principles against project policy. The Pi extension discovers an existing
vault through a small pointer; it never seeds or publishes memory automatically.
Maintain indexes explicitly. The Claude hooks are not Pi hooks.

`ruminate` can extract Claude and Pi JSONL text, excluding tools and thinking,
into a private directory. Select one project's history and obtain approval before
handing private history to analysis agents. No real history ships in this repo.
Paid skills and the local tldraw skill remain in `~/.skills-private`, not GitHub
public dotfiles; restore their ignored links separately on another machine.

## Muster portability and safety

Muster is not installed by default (removed 2026-11-28: about 25 calls in 60
days, and its 27 tools cost about 10.6k tokens on every call). To bring it
back, add `git:github.com/joelhooks/pi-muster` to `pi-packages.txt` and run
`agent-tooling sync`. The notes below still apply when it is installed.

A private `~/.config/muster/roster.json` is seeded from the live Pi default model
only when absent. Existing rosters are never overwritten. No private gateway
model IDs are committed. Edit the roster when your preferred role models change.

Fish exports `MUSTER_WORKER_WORKTREE=$HOME/.local/bin/muster-worker-worktree`.
The adapter produces the `worktree`, `branch`, and exact `base` receipts Muster
requires, using independent Git clones. It refuses dirty/untracked/ignored work and
unharvested commits on normal removal. `--force` is destructive and requires
approval; Muster additionally requires verified packet evidence before using it.

The upstream author's optional private desk extension is not copied. Use
Muster's built-in `desk_inbox`, `desk_answer`, and Switchboard instead. Clone
workers, packet verification and packet landing use the portable adapter; a
live factory launch still needs explicit project/lane/agent authorization.
No factories, recurring watches or Noodle loops start just by installing tools.

Noodle is installed through the narrowly trusted Homebrew formula
`poteto/tap/noodle`. Its portable CLI skill is global. Project backlog adapters,
provider selection, and scheduled skills are configured per project; no Noodle
loop is started and no Stratus project settings are changed by this bootstrap.

## rat-stack is a scaffold, not an ambient migration

```sh
agent-tooling rat-check
```

This uses scoped Node 24.18.0 and pnpm 11.3.0, installs exact dependencies and
hooks, builds the cold-clone core dependency, fetches pinned code objects, and
runs the upstream check/test/build fence. It leaves unrelated projects' runtimes
unchanged. If fnm downloads fail behind a corporate CA, fix its trust setup or
install a checksum-verified official binary; never disable TLS verification.
Create a new template repository only after agreeing its name and visibility.
Do not globally load rat-stack's project extension or deploy its infrastructure.

## Dillon upstream sync (2026-10-29)

Merged `dmmulroy/.dotfiles` through `56e9c3f`, retaining personal skills,
Git identity, Cloudflare integrations, Jira, goal safety, MCP configuration,
and the existing agent-tooling bootstrap.

- Fish now caches Starship initialization and guards direnv startup.
- Neovim uses smart-splits v3 with Herdr and Rex backends; the old custom
  Herdr navigation module is removed.
- Herdr Code Mode is installed alongside Bellwether/Muster. Its deferred
  SDK-operation tools have distinct names; use the existing bounded
  Bellwether tools for ordinary pane/agent work. `PI_HERDR_CODEMODE=0` disables
  the additional surface. Existing Pi sessions are not reloaded automatically.
- Private gateway supports Workers AI classifiers. Workspace Pi dependencies
  now require 1.4.0, matching the installed runtime; the transport implements
  its compatibility contract and Clef Omni uses current built-in metadata.
- Skill discovery deduplicates real paths. Deployment guard changes retain
  local policy and add upstream redirection/workspace handling.
- Rex and Tinycast configuration is available, but neither app was installed
  or launched by this sync. Raycast remains in the Brewfile. `dot update`
  inherits upstream Rex installation/update behavior; inspect that workflow
  before running a broad update if you do not want Rex installed.
- Node runtime preinstallation retains the existing default rather than
  selecting Vite+ LTS globally. FNM/project runtime configuration is preserved.

Validation: 134 extension tests, six extension typechecks, six agent-tooling
behavior tests, the xAI catalog regression, Fish syntax, Bash syntax, and
agent-tooling ShellCheck passed. Stow and Neovim plugin synchronization ran
locally. Tests use fixture servers; no live classifier request, deployment,
Herdr restart, or GUI application switch was performed.

The following older verification snapshot is historical, not current version
or security-audit evidence.

## Verification and known limits (2026-10-02)

- Pi 1.0.0 and Herdr binary 0.9.2 installed; live Herdr server 0.8.2 retained.
- Noodle 0.1.5 installed. Until 0.6.0, Bellwether 1.5.0, Muster 0.1.0 and
  Intercom 0.16.0 loaded from the verified GitHub sources.
- Pi loader: no extension errors or skill collisions. Bounded Bellwether
  current-pane read and watch/cancel passed; Until list and Muster's missing
  project refusal passed without model calls or creating lanes.
- Local Pi workspace checks and clone/history/brain behavior tests pass.
- Until upstream declares a host-provided Pi TUI package as a runtime dependency;
  Pi warns. It loads successfully; no local upstream patch is hidden here.
- Pi 1.0.0's published shrinkwrap pins `brace-expansion` 5.0.9. npm audit reports
  a high-severity denial-of-service advisory; routine update/audit-fix does not
  override that shrinkwrap. A fixed upstream release is needed. Do not claim a
  clean security audit or disable shrinkwrap integrity to silence it.
- rat-stack installs, its CLI/core build passes, and 57 of 58 fence tasks pass.
  One upstream content test expects empty stderr but receives a local npm config
  warning for `${NPM_TOKEN}`. The test's child process does not retain the caller's
  npm-config overrides. The fence remains failing; no rule/test is weakened.

Local verification:

```sh
python3 tests/test-agent-tooling.py -v
bash -n dot home/.local/bin/agent-tooling
shellcheck home/.local/bin/agent-tooling
fish --no-execute home/.config/fish/conf.d/agent-tooling.fish
(cd home/.pi && npm run check)
(cd home/.pi && node --import tsx --test agent/extensions/tests/brainmaxxing.test.ts)
git diff --check
```
