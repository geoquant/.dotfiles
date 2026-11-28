#!/bin/sh
# Rebuild the local Pi package ~/.local/share/pstack-pi from the upstream pstack at
# ~/dev/tools/cursor-plugins/pstack (sparse checkout of github.com/cursor/plugins).
#
#   git -C ~/dev/tools/cursor-plugins pull --ff-only && sh ~/.local/share/pstack-pi-build.sh
#
# Pi adaptations, reapplied on every build:
# - bro, how, reflect, tdd and teach register as pstack-<name>, so the user's own skills of those
#   names in ~/.agents/skills keep theirs. Directory names stay upstream's so relative links work.
# - poteto-mode can be invoked by the model (no disable-model-invocation) on "go poteto mode",
#   and gets a Pi paragraph after a Pi harness paragraph.
# The previous package is kept at ~/.local/share/pstack-pi.prev until the next build.
set -eu
src=~/dev/tools/cursor-plugins/pstack
# The package is vendored in the dotfiles repo and stowed to ~/.local/share/pstack-pi as one
# folder symlink, so build into the repo copy; the stowed path follows it.
dest=~/.dotfiles/home/.local/share/pstack-pi
stage=~/.cache/pstack-pi.next
prev=~/.cache/pstack-pi.prev
mkdir -p ~/.cache

rm -rf "$stage"
mkdir -p "$stage"
cp -R "$src/skills" "$src/agents" "$src/LICENSE" "$stage/"
rm -rf "$stage"/skills/*/scripts/node_modules

for name in bro how reflect tdd teach; do
  file="$stage/skills/$name/SKILL.md"
  sed -i '' "1,5s/^name: $name\$/name: pstack-$name/" "$file"
  grep -q "^name: pstack-$name\$" "$file" || { echo "rename failed: $file" >&2; exit 1; }
done

# Upstream marks nearly every skill disable-model-invocation (manual-only): they stay out of
# the agent's skill list, poteto-mode reads them by path, and /skill:NAME runs them. Keep that.
# When the user names one, ~/.pi/agent/AGENTS.md has the agent find it with
# `skill-visibility find NAME`; ~/.agents/skill-visibility.conf can make any of them visible,
# and the build applies it below.

poteto="$stage/skills/poteto-mode/SKILL.md"
# Older upstreams had a "## Harness" section: the Pi paragraph goes after its heading. Newer ones
# don't: it becomes its own "## Pi harness" section before "## Writing the reply".
grep -qE '^## (Harness|Writing the reply)$' "$poteto" || { echo "no anchor heading in $poteto" >&2; exit 1; }
has_harness=0
grep -q '^## Harness$' "$poteto" && has_harness=1
awk -v has_harness="$has_harness" '
  function pi_para() {
    print "**Pi installation.** Resolve routed pstack skills from this package'"'"'s sibling skill directories, not by an ambiguous global name. The bundled `bro`, `how`, `reflect`, `teach`, and `tdd` directories register as `pstack-bro`, `pstack-how`, `pstack-reflect`, `pstack-teach`, and `pstack-tdd`; the user'"'"'s original skills remain unchanged. Read `~/.agents/pstack-models.md` when selecting models; if setup has not been completed, inherit the current model rather than using unverified Cursor slugs. Use Pi'"'"'s governed subagent workflow only when delegation is authorized, with capability discovery and its documented launch contract. Use `until` for watches or recurrence rather than shell sleep loops. Follow the user'"'"'s project gates and existing permission rules for external actions, commits, pushes, and merges. A request to install pstack is not a request to run its playbooks or launch agents."
  }
  NR <= 8 && /^disable-model-invocation:/ { next }
  NR <= 8 && /^description:/ && !described {
    print "description: poteto'"'"'s engineering workflow with playbooks, decision trails, simple code, and verified work. Use when the user says \"go poteto mode\", \"poteto\", or \"/skill:poteto-mode\"."
    described = 1
    next
  }
  !has_harness && /^## Writing the reply$/ && !done {
    print "## Pi harness"
    print ""
    pi_para()
    print ""
    print
    done = 1
    next
  }
  { print }
  has_harness && /^## Harness$/ && !done {
    print ""
    pi_para()
    done = 1
  }
  END { if (!done) exit 1 }
' "$poteto" > "$poteto.tmp" && mv "$poteto.tmp" "$poteto"

cat > "$stage/package.json" <<'JSON'
{
  "name": "pstack-pi-local",
  "private": true,
  "keywords": ["pi-package"],
  "pi": {
    "skills": ["./skills"],
    "extensions": [],
    "prompts": [],
    "themes": []
  }
}
JSON

commit=$(git -C "$src" rev-parse HEAD)
count=$(ls "$stage/skills" | wc -l | tr -d ' ')
cat > "$stage/README.md" <<EOF
# Pstack for Pi

Built from https://github.com/cursor/plugins/tree/main/pstack at commit $commit by
\`~/.local/share/pstack-pi-build.sh\`.

Upstream checkout: \`~/dev/tools/cursor-plugins/pstack\`. Installed local Pi package: \`~/.local/share/pstack-pi\`,
listed in \`~/.pi/agent/settings.json\` packages.

All $count upstream skills are included. To keep the user's own skills, five register under new
names: \`pstack-bro\`, \`pstack-how\`, \`pstack-reflect\`, \`pstack-teach\` and \`pstack-tdd\`. Their
directories keep upstream names so relative references stay valid. Skills keep
upstream's manual-only \`disable-model-invocation\` (run them with \`/skill:NAME\`; agents find
them with \`skill-visibility find NAME\`); \`~/.agents/skill-visibility.conf\` overrides any of them.
\`poteto-mode\` has a Pi-specific description and a Pi harness paragraph.

Not updated by \`pi update\`. To refresh:

    git -C ~/dev/tools/cursor-plugins pull --ff-only && sh ~/.local/share/pstack-pi-build.sh

The build installs \`poteto-mode/scripts\` dependencies with Bun's frozen lockfile and lifecycle
scripts off. \`statechart\` needs none at run time (Node 22.18+, Bun 1.1.5+ or Deno 2, and TLC from
Java with tla2tools); run it as \`~/.local/share/pstack-pi/skills/statechart/scripts/statechart\`.
EOF

(cd "$stage/skills/poteto-mode/scripts" && bun install --frozen-lockfile --ignore-scripts >/dev/null)

rm -rf "$prev"
[ -d "$dest" ] && mv "$dest" "$prev"
mv "$stage" "$dest"
# Stow may have linked the old copy file by file; make the live path one folder link.
live=~/.local/share/pstack-pi
if [ ! -L "$live" ]; then
  rm -rf "$live"
  ln -s ../../.dotfiles/home/.local/share/pstack-pi "$live"
fi
# Overrides from ~/.agents/skill-visibility.conf (manual/auto per skill).
if command -v skill-visibility >/dev/null 2>&1; then
  skill-visibility apply >/dev/null
fi
echo "pstack-pi rebuilt from $commit: $count skills"
