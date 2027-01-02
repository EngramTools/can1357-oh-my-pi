/**
 * `get_usage_reports`: the provider usage reports behind `/usage`, served over RPC.
 */
import type { UsageReport } from "@oh-my-pi/pi-ai";
import type { AgentSession } from "../../session/agent-session";
import { collapseSharedUsageReports } from "../../session/usage-display";
import {
	limitMatchesActiveAccount,
	reportMatchesActiveAccount,
	sessionActiveAccount,
} from "../../slash-commands/helpers/active-oauth-account";
import { requestUsageReports } from "../../slash-commands/helpers/usage-report";

/** One account's usage report, without the provider's raw payload. */
export interface RpcUsageReport extends Omit<UsageReport, "raw"> {
	/** Whether this is the stored account the session last picked for the provider. */
	active: boolean;
}

/**
 * Usage reports of every account, marking the ones this session uses. Reads the auth storage directly:
 * `AgentSession.fetchUsageReports` also starts the salvage sweep, which can spend a saved reset or ask to,
 * and a client showing usage must do neither.
 */
export async function readRpcUsageReports(
	session: Pick<AgentSession, "settings" | "modelRegistry" | "sessionId">,
): Promise<RpcUsageReport[]> {
	const { settings, modelRegistry, sessionId } = session;
	const { authStorage } = modelRegistry;
	const reports = await requestUsageReports({
		settings,
		modelRegistry,
		fetchUsageReports: () =>
			authStorage.usage.reports({ baseUrlResolver: provider => modelRegistry.getProviderBaseUrl(provider) }),
	});
	return collapseSharedUsageReports(reports ?? []).map(({ raw: _raw, ...report }) => {
		// Before the session picks a credential, the identity lookup guesses the first stored account.
		// `sticky` covers stored API keys; it hides a login while an env key exists, though the login is served first.
		const picked =
			authStorage.oauth.accounts(report.provider, sessionId).some(account => account.active) ||
			authStorage.sessions.sticky?.(report.provider, sessionId) !== undefined;
		const account = picked ? sessionActiveAccount(authStorage, report.provider, sessionId) : undefined;
		// A report can carry only saved resets or notes, leaving no limit to match.
		const active =
			report.limits.length > 0
				? reportMatchesActiveAccount(report, account)
				: limitMatchesActiveAccount(report, undefined, account);
		return { ...report, active };
	});
}
