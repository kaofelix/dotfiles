/**
 * Herdr session map: records which session file this pi process is writing, so Herdr's references drawer can find the
 * session of the agent in a terminal from its pid. Writes ~/.pi/agent/herdr-sessions/<pid>.json on every session start
 * (new, resume, fork, reload) and removes it when pi quits. Stale files from crashed processes are pruned at startup.
 */

import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DIR = join(homedir(), ".pi", "agent", "herdr-sessions");
const FILE = join(DIR, `${process.pid}.json`);

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

function prune(): void {
	try {
		for (const name of readdirSync(DIR)) {
			const pid = Number(name.replace(/\.json$/, ""));
			if (Number.isInteger(pid) && pid !== process.pid && !alive(pid)) unlinkSync(join(DIR, name));
		}
	} catch {
		// nothing recorded yet
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx) => {
		const sessionFile = ctx.sessionManager.getSessionFile();
		try {
			mkdirSync(DIR, { recursive: true });
			if (event.reason === "startup") prune();
			if (!sessionFile) {
				unlinkSync(FILE);
				return;
			}
			writeFileSync(
				FILE,
				JSON.stringify({ pid: process.pid, sessionFile, sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.sessionManager.getCwd() }) + "\n",
			);
		} catch {
			// best effort: the drawer falls back to the folder's newest session
		}
	});

	pi.on("session_shutdown", async (event) => {
		if (event.reason !== "quit") return;
		try {
			unlinkSync(FILE);
		} catch {
			// already gone
		}
	});
}
