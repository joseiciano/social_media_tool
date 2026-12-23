import { z } from "zod";
import type { AccountCandidate, AdapterCtx } from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	linkedinFetch,
	parseLinkedin,
	typedErrorOfResponse,
	USERINFO_URL,
} from "./http";

const Userinfo = z.object({
	sub: z.string().min(1),
	name: z.string().optional(),
});

export type LinkedinMember = { sub: string; name: string };

/** The member the token belongs to: `GET /v2/userinfo` gives `sub` (the member id) and `name`. */
export async function fetchUserinfo(
	ctx: AdapterCtx,
	accessToken: string,
	options: { connecting: boolean },
): Promise<LinkedinMember> {
	const response = await linkedinFetch(ctx, USERINFO_URL, {
		headers: { authorization: `Bearer ${accessToken}` },
	});
	if (!response.ok) {
		throw typedErrorOfResponse(response, { ...options, now: ctx.now() });
	}
	const info = await parseLinkedin(response, Userinfo);
	const name = info.name?.trim();
	if (info.name !== undefined && !name) {
		throw new PermanentError({
			message: "LinkedIn sent a profile without a name.",
			userMessage: "LinkedIn sent a profile without a name. Try again later.",
		});
	}
	return { sub: info.sub, name: name || info.sub };
}

export function candidateOf(member: LinkedinMember): AccountCandidate {
	return {
		platform: "linkedin",
		externalAccountId: member.sub,
		vendorChannelId: member.sub,
		handle: member.name,
		displayName: member.name,
	};
}
