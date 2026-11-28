# User instructions

## Skills

Many installed skills are manual-only (`disable-model-invocation: true`), so they are missing from the skill list and from `skill_find`. When the user names a skill, or a `/name` command, that is not in your list, look it up before saying it is not installed:

```sh
skill-visibility find NAME
```

Then read that `SKILL.md` and follow it. Which skills are manual-only is set in `~/.agents/skill-visibility.conf`; change visibility there and run `skill-visibility apply`, not by editing a skill's frontmatter.
