import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { UsageReport } from "@oh-my-pi/pi-ai";
import * as envApiKey from "@oh-my-pi/pi-ai/env-api-key";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { readRpcUsageReports } from "@oh-my-pi/pi-coding-agent/modes/rpc/rpc-usage";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";

const ACCOUNTS = ["first", "second"].map(name => ({
	accountId: `account-${name}`,
	email: `${name}@example.com`,
	orgId: `org-${name}`,
}));

const report = (identity: (typeof ACCOUNTS)[number]): UsageReport => ({
	provider: "anthropic",
	fetchedAt: 1,
	limits: [
		{
			id: "anthropic:5h",
			label: "Claude 5 Hour",
			scope: { provider: "anthropic", windowId: "5h" },
			window: { id: "5h", label: "5 Hour", resetsAt: 2 },
			amount: { usedFraction: 0.5, unit: "percent" },
		},
	],
	metadata: identity,
	raw: { internal: "provider payload" },
});

describe("RPC get_usage_reports", () => {
	let authStorage: AuthStorage;

	beforeEach(async () => {
		vi.spyOn(envApiKey, "getEnvApiKey").mockReturnValue(undefined);
		authStorage = await AuthStorage.create(":memory:", { usageProviderResolver: () => undefined });
		await authStorage.credentials.set(
			"anthropic",
			ACCOUNTS.map(identity => ({
				type: "oauth" as const,
				access: `access-${identity.accountId}`,
				refresh: `refresh-${identity.accountId}`,
				expires: Date.now() + 3_600_000,
				...identity,
			})),
		);
	});

	afterEach(() => {
		authStorage.close();
		vi.restoreAllMocks();
	});

	const read = () =>
		readRpcUsageReports({
			settings: Settings.isolated(),
			modelRegistry: new ModelRegistry(authStorage, undefined, { ignoreLocalModelConfig: true }),
			sessionId: "session",
		});

	test.each([
		["without an env key", undefined],
		["with an env key, which a login outranks", "env-key"],
	])("marks no account until the session has picked one, then only that one (%s)", async (_name, envKey) => {
		vi.spyOn(envApiKey, "getEnvApiKey").mockReturnValue(envKey);
		vi.spyOn(authStorage.usage, "reports").mockResolvedValue(ACCOUNTS.map(report));
		const active = async () => (await read()).map(entry => [entry.metadata?.email, entry.active]);

		expect(await active()).toEqual([
			["first@example.com", false],
			["second@example.com", false],
		]);

		const second = authStorage.oauth.accounts("anthropic").find(account => account.email === "second@example.com");
		authStorage.sessions.pin("anthropic", "session", second!.credentialId);
		expect(await authStorage.keys.get("anthropic", "session")).toBe("access-account-second");
		expect(await active()).toEqual([
			["first@example.com", false],
			["second@example.com", true],
		]);
	});

	test("marks the picked account in reports without limits, for logins and stored API keys", async () => {
		await authStorage.credentials.set("ollama-cloud", [
			{ type: "api_key", key: "key-first" },
			{ type: "api_key", key: "key-second" },
		]);
		const keyIds = authStorage.credentials.list("ollama-cloud").map(row => row.id);
		const login = authStorage.oauth.accounts("anthropic").find(account => account.email === "second@example.com");
		authStorage.sessions.pin("anthropic", "session", login!.credentialId);
		vi.spyOn(authStorage.sessions, "sticky").mockImplementation(provider =>
			provider === "ollama-cloud" ? { type: "api_key", index: 1, credentialId: keyIds[1]! } : undefined,
		);
		vi.spyOn(authStorage.usage, "reports").mockResolvedValue([
			...ACCOUNTS.map(identity => ({ ...report(identity), limits: [], resetCredits: { availableCount: 1 } })),
			...keyIds.map(credentialId => ({
				provider: "ollama-cloud",
				fetchedAt: 1,
				limits: [],
				metadata: { credentialId },
			})),
		]);

		expect((await read()).map(entry => entry.active)).toEqual([false, true, false, true]);
	});

	test("leaves the provider's raw payload out, and is empty when nothing reports usage", async () => {
		const reports = vi.spyOn(authStorage.usage, "reports").mockResolvedValue([report(ACCOUNTS[0]!)]);
		const [entry] = await read();
		expect(entry).toMatchObject({ limits: [{ amount: { usedFraction: 0.5 }, window: { resetsAt: 2 } }] });
		expect(entry).not.toHaveProperty("raw");

		reports.mockResolvedValue(null);
		expect(await read()).toEqual([]);
	});
});
