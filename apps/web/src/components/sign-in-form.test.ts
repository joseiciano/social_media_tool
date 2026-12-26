import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SignInForm } from "./sign-in-form";

async function renderForm(resetEnabled: boolean): Promise<string> {
	const root = createRootRoute({
		component: () =>
			createElement(SignInForm, {
				email: "",
				password: "",
				errors: {},
				formError: null,
				pending: false,
				resetEnabled,
				onEmailChange: () => {},
				onPasswordChange: () => {},
				onSubmit: () => {},
			}),
	});
	const forgot = createRoute({
		getParentRoute: () => root,
		path: "/forgot-password",
	});
	const router = createRouter({
		routeTree: root.addChildren([forgot]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	return renderToString(createElement(RouterProvider, { router }));
}

describe("SignInForm reset link", () => {
	it("links to /forgot-password when reset is on", async () => {
		const html = await renderForm(true);
		expect(html).toContain("Forgot password?");
		expect(html).toContain('href="/forgot-password"');
	});

	it("shows no reset link when reset is off", async () => {
		const html = await renderForm(false);
		expect(html).toContain("Sign in");
		expect(html).not.toContain("Forgot password?");
		expect(html).not.toContain("forgot-password");
	});
});
