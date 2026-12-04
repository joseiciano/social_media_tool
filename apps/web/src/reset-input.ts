import { MIN_PASSWORD_LENGTH } from "@app/auth";
import { z } from "zod";

export const ForgotPasswordInput = z.object({
	email: z.email({ error: "Enter a valid email address." }).max(254),
});

export const ResetPasswordInput = z.object({
	password: z
		.string()
		.min(MIN_PASSWORD_LENGTH, {
			error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
		})
		.max(128, { error: "Password must be at most 128 characters." }),
});

export const ResetPasswordSearch = z.object({
	token: z.string().max(256).optional().catch(undefined),
	error: z.string().max(64).optional().catch(undefined),
});

export type FieldError = { error?: string };

function firstError(parsed: {
	success: false;
	error: z.ZodError;
}): string | undefined {
	return parsed.error.issues[0]?.message;
}

export function validateForgotPassword(
	input: unknown,
): { ok: true; email: string } | { ok: false; error: string | undefined } {
	const parsed = ForgotPasswordInput.safeParse(input);
	return parsed.success
		? { ok: true, email: parsed.data.email }
		: { ok: false, error: firstError(parsed) };
}

export function validateNewPassword(
	input: unknown,
): { ok: true; password: string } | { ok: false; error: string | undefined } {
	const parsed = ResetPasswordInput.safeParse(input);
	return parsed.success
		? { ok: true, password: parsed.data.password }
		: { ok: false, error: firstError(parsed) };
}
