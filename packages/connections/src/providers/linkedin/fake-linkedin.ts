import { z } from "zod";
import { AUTH_URL, TOKEN_URL, USERINFO_URL } from "./http";

export type FakeMember = { sub: string; name: string };

export const FAKE_MEMBER_1: FakeMember = {
	sub: "fake-member-0001",
	name: "First Member",
};
export const FAKE_MEMBER_2: FakeMember = {
	sub: "fake-member-0002",
	name: "Second Member",
};

export const FAKE_CLIENT_ID = "fake-linkedin-client-id";
export const FAKE_CLIENT_SECRET = "fake-linkedin-client-secret";
export const GRANTED_SCOPES = "openid,profile,w_member_social";
export const FAKE_EXPIRES_IN = 5_183_999;

export type FakeLinkedinOptions = {
	/** Authorization code -> the member who signed in. */
	codes?: Record<string, FakeMember>;
	/** The `scope` the token response names. Default: all three; `null` leaves it out. */
	scope?: string | null;
	/** The member of any access token the fake did not issue (a stored credential of a test). */
	otherTokens?: FakeMember;
	/** Answer the token call with this status and error. */
	tokenFailure?: { status: number; error?: string };
	/** Answer the userinfo call with this status. */
	userinfoFailure?: { status: number; headers?: Record<string, string> };
	/** Answer the userinfo call with a redirect. */
	userinfoRedirect?: boolean;
	/** The `name` the userinfo answer carries (default: the member's name); `null` leaves it out. */
	userinfoName?: string | null;
};

export type FakeLinkedinCall = {
	url: string;
	method: string;
	authorization: string | null;
	redirect: RequestRedirect;
	body: URLSearchParams | null;
};

export type FakeLinkedin = {
	fetch: typeof fetch;
	calls: FakeLinkedinCall[];
	/** The code LinkedIn would put on the callback after `member` signed in. */
	approve(member: FakeMember): URLSearchParams;
	/** The `state` of an authorization URL. */
	stateOf(url: string): string;
};

/** A fake LinkedIn: the token endpoint and `userinfo`. No live call. */
export function createFakeLinkedin(
	options: FakeLinkedinOptions = {},
): FakeLinkedin {
	const codes = new Map<string, FakeMember>(
		Object.entries(options.codes ?? {}),
	);
	const tokens = new Map<string, FakeMember>();
	const calls: FakeLinkedinCall[] = [];
	let counter = 0;

	const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		const body =
			request.method === "POST"
				? new URLSearchParams(await request.clone().text())
				: null;
		calls.push({
			url: request.url,
			method: request.method,
			authorization: request.headers.get("authorization"),
			redirect: request.redirect,
			body,
		});
		const where = url.origin + url.pathname;
		if (where === TOKEN_URL) {
			if (options.tokenFailure) {
				return Response.json(
					{ error: options.tokenFailure.error ?? "invalid_request" },
					{ status: options.tokenFailure.status },
				);
			}
			const code = body?.get("code") ?? "";
			const member = codes.get(code);
			if (
				body?.get("grant_type") !== "authorization_code" ||
				body.get("client_id") !== FAKE_CLIENT_ID ||
				body.get("client_secret") !== FAKE_CLIENT_SECRET ||
				!member
			) {
				return Response.json({ error: "invalid_request" }, { status: 400 });
			}
			codes.delete(code);
			counter += 1;
			const accessToken = `fake-access-token-${counter}`;
			tokens.set(accessToken, member);
			const scope =
				options.scope === undefined ? GRANTED_SCOPES : options.scope;
			return Response.json({
				access_token: accessToken,
				expires_in: FAKE_EXPIRES_IN,
				...(scope === null ? {} : { scope }),
			});
		}
		if (where === USERINFO_URL) {
			if (options.userinfoRedirect) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://evil.example/" },
				});
			}
			if (options.userinfoFailure) {
				return new Response(null, {
					status: options.userinfoFailure.status,
					headers: options.userinfoFailure.headers ?? {},
				});
			}
			const member =
				tokens.get(
					(request.headers.get("authorization") ?? "").replace(/^Bearer /, ""),
				) ?? options.otherTokens;
			if (!member) return Response.json({}, { status: 401 });
			const name =
				options.userinfoName === undefined ? member.name : options.userinfoName;
			return Response.json({
				sub: member.sub,
				...(name === null ? {} : { name }),
			});
		}
		return new Response("not found", { status: 404 });
	}) as typeof fetch;

	return {
		fetch: fakeFetch,
		calls,
		approve(member) {
			counter += 1;
			const code = `fake-code-${counter}`;
			codes.set(code, member);
			return new URLSearchParams({ code });
		},
		stateOf(url) {
			if (!url.startsWith(AUTH_URL)) throw new Error("Not a LinkedIn URL.");
			return z.string().parse(new URL(url).searchParams.get("state"));
		},
	};
}
