import { z } from "zod";

export const SignInInput = z.object({
	email: z.email({ error: "Enter a valid email address." }).max(254),
	password: z.string().min(1, { error: "Enter your password." }).max(128),
});

export type SignInFieldErrors = { email?: string; password?: string };

export function validateSignIn(
	input: unknown,
):
	| { ok: true; value: z.infer<typeof SignInInput> }
	| { ok: false; errors: SignInFieldErrors } {
	const parsed = SignInInput.safeParse(input);
	if (parsed.success) return { ok: true, value: parsed.data };
	const errors: SignInFieldErrors = {};
	for (const issue of parsed.error.issues) {
		const field = issue.path[0];
		if ((field === "email" || field === "password") && !errors[field]) {
			errors[field] = issue.message;
		}
	}
	return { ok: false, errors };
}

/** `notice` carries a fixed key, never text: an unknown value is dropped. */
export const SIGN_IN_NOTICES = {
	"account-deleted":
		"Account deletion started. Your data is deleted in the background. You cannot sign in to this account again.",
} as const;

export const SignInSearch = z.object({
	redirect: z.string().optional(),
	notice: z.enum(["account-deleted"]).optional().catch(undefined),
});
