/**
 * Ends the current task. A WeakRef target stays alive until the current task ends: a zero-length
 * sleep yields one task so the next collection can clear it (no wall-clock wait; fake timers cannot
 * end a task).
 */
function endTask(): Promise<void> {
	return Bun.sleep(0);
}

/**
 * How long collection polling runs. JSC's JIT worklist can keep a dropped object reachable for
 * seconds after earlier files warm the session code (observed ~4 s locally, >8 s on loaded CI
 * runners). Polling past that window keeps transient retention from failing a test. A healthy
 * release returns on the first poll that sees it collected. The deadline only bounds how long a
 * real leak takes to fail.
 */
export const COLLECT_DEADLINE_MS = 15_000;

/**
 * Returns how many of `refs`' targets are still reachable after collecting across event-loop turns.
 * Bun's conservative stack scan can pin the most recently dropped object in a stale native stack
 * slot (deterministically so on Windows). Callers settle several targets and tolerate one survivor
 * for that reason. Keep whatever should hold the targets (an owner signal, a transcript) live until
 * this returns, by reading it afterwards. A dead local lets the runtime collect what it alone
 * reached. Polling ends when the survivor count stops changing for 2 seconds or the collection
 * deadline passes. JIT worklist retention releases over seconds.
 */
export async function liveAfterGc(refs: WeakRef<object>[]): Promise<number> {
	let live = refs.length;
	let last = -1;
	let stableSince = Date.now();
	const deadline = Date.now() + COLLECT_DEADLINE_MS;
	for (;;) {
		Bun.gc(true);
		live = refs.filter(ref => ref.deref() !== undefined).length;
		if (live === 0) break;
		if (live !== last) {
			last = live;
			stableSince = Date.now();
		}
		if (Date.now() - stableSince >= 2_000 || Date.now() > deadline) break;
		await endTask();
		await Bun.sleep(100);
	}
	return live;
}

/** Whether `ref`'s target is collected within `deadlineMs`, polling with full collections. */
export async function collected(ref: WeakRef<object>, deadlineMs: number): Promise<boolean> {
	const deadline = Date.now() + deadlineMs;
	for (;;) {
		await endTask();
		Bun.gc(true);
		if (ref.deref() === undefined) return true;
		if (Date.now() > deadline) return false;
		await Bun.sleep(100);
	}
}
