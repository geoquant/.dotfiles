import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { findRepositoryRoot, repositoryOpencodeSkills } from "../repo-opencode-skills.ts";

function skill(directory: string, name: string): string {
	const path = join(directory, name);
	mkdirSync(path, { recursive: true });
	writeFileSync(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: test\n---\n`);
	return path;
}

test("loads repository skills that are not installed globally, from any subdirectory", () => {
	const base = mkdtempSync(join(tmpdir(), "repo-skills-"));
	const repository = join(base, "stratus");
	const skills = join(repository, ".opencode", "skills");
	const global = join(base, "global");
	mkdirSync(join(repository, ".git"), { recursive: true });
	mkdirSync(join(repository, "src", "deep"), { recursive: true });
	mkdirSync(global);
	const onlyHere = skill(skills, "repo-validation");
	const linked = skill(skills, "kumo-usage");
	symlinkSync(linked, join(global, "kumo-usage"));
	mkdirSync(join(skills, "not-a-skill"));

	assert.deepEqual(repositoryOpencodeSkills(join(repository, "src", "deep"), global), [onlyHere]);
});

test("treats a worktree's .git file as the repository root", () => {
	const worktree = mkdtempSync(join(tmpdir(), "repo-skills-worktree-"));
	writeFileSync(join(worktree, ".git"), "gitdir: /elsewhere\n");
	const onlyHere = skill(join(worktree, ".opencode", "skills"), "pr");

	assert.equal(findRepositoryRoot(worktree), worktree);
	assert.deepEqual(repositoryOpencodeSkills(worktree, join(worktree, "no-global")), [onlyHere]);
});

test("loads nothing outside a repository with .opencode/skills", () => {
	const repository = mkdtempSync(join(tmpdir(), "repo-skills-none-"));
	mkdirSync(join(repository, ".git"));

	assert.deepEqual(repositoryOpencodeSkills(repository), []);
});
