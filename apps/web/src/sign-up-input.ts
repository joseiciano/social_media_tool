import { MIN_PASSWORD_LENGTH } from "@app/auth";
import { z } from "zod";

export const SignUpInput = z.object({
	email: z.email({ error: "Enter a valid email address." }).max(254),
	password: z
		.string()
		.min(MIN_PASSWORD_LENGTH, {
			error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
		})
		.max(128),
});

export type SignUpFieldErrors = { email?: string; password?: string };

export function validateSignUp(
	input: unknown,
):
	| { ok: true; value: z.infer<typeof SignUpInput> }
	| { ok: false; errors: SignUpFieldErrors } {
	const parsed = SignUpInput.safeParse(input);
	if (parsed.success) return { ok: true, value: parsed.data };
	const errors: SignUpFieldErrors = {};
	for (const issue of parsed.error.issues) {
		const field = issue.path[0];
		if ((field === "email" || field === "password") && !errors[field]) {
			errors[field] = issue.message;
		}
	}
	return { ok: false, errors };
}
