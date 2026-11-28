import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Find the repository root above cwd: the nearest directory holding `.git` (a directory, or a file in a worktree). */
export function findRepositoryRoot(cwd: string): string | undefined {
	for (let directory = cwd; ; directory = dirname(directory)) {
		if (existsSync(join(directory, ".git"))) return directory;
		if (dirname(directory) === directory) return undefined;
	}
}

/**
 * The skill directories in `<repository>/.opencode/skills` that are not already installed
 * globally under `globalSkills`, so a skill linked into both places loads once.
 */
export function repositoryOpencodeSkills(cwd: string, globalSkills = join(homedir(), ".agents", "skills")): string[] {
	const root = findRepositoryRoot(cwd);
	if (!root) return [];
	const skills = join(root, ".opencode", "skills");
	if (!existsSync(skills)) return [];
	return readdirSync(skills, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(skills, entry.name, "SKILL.md")))
		.filter((entry) => !existsSync(join(globalSkills, entry.name)))
		.map((entry) => join(skills, entry.name))
		.sort();
}

/**
 * Load a repository's `.opencode/skills` (Stratus keeps its team skills there) only while
 * working inside that repository or one of its worktrees, instead of linking them into
 * ~/.agents/skills where every session in every project pays for their descriptions.
 */
export default function registerRepoOpencodeSkills(pi: Pick<ExtensionAPI, "on">): void {
	pi.on("resources_discover", async (event) => ({ skillPaths: repositoryOpencodeSkills(event.cwd) }));
}
