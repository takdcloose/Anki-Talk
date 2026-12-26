// Runs commands. Kept apart so tests can replace it.

import { spawnSync } from "node:child_process";

/**
 * Runs a command and returns { status, stdout }. With `capture`, stdout is
 * returned instead of printed, and stdin is closed so the command cannot wait
 * for an answer nobody sees; stderr always goes to the terminal.
 */
export function run(command, args, { cwd, capture = false } = {}) {
	const result = spawnSync(command, args, {
		cwd,
		stdio: [capture ? "ignore" : "inherit", capture ? "pipe" : "inherit", "inherit"],
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}
