# Pstack for Pi

Built from https://github.com/cursor/plugins/tree/main/pstack at commit b7b93c36be9bcc36a74db438e0fd385d660bc559 by
`~/.local/share/pstack-pi-build.sh`.

Upstream checkout: `~/dev/tools/cursor-plugins/pstack`. Installed local Pi package: `~/.local/share/pstack-pi`,
listed in `~/.pi/agent/settings.json` packages.

All 59 upstream skills are included. To keep the user's own skills, five register under new
names: `pstack-bro`, `pstack-how`, `pstack-reflect`, `pstack-teach` and `pstack-tdd`. Their
directories keep upstream names so relative references stay valid. Skills keep
upstream's manual-only `disable-model-invocation` (run them with `/skill:NAME`; agents find
them with `skill-visibility find NAME`); `~/.agents/skill-visibility.conf` overrides any of them.
`poteto-mode` has a Pi-specific description and a Pi harness paragraph.

Not updated by `pi update`. To refresh:

    git -C ~/dev/tools/cursor-plugins pull --ff-only && sh ~/.local/share/pstack-pi-build.sh

The build installs `poteto-mode/scripts` dependencies with Bun's frozen lockfile and lifecycle
scripts off. `statechart` needs none at run time (Node 22.18+, Bun 1.1.5+ or Deno 2, and TLC from
Java with tla2tools); run it as `~/.local/share/pstack-pi/skills/statechart/scripts/statechart`.
