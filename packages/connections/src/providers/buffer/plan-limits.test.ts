import { describe, expect, it } from "vitest";
import { CHOOSE_ORGANIZATION_FIRST } from "./channels";
import { createFakeBuffer, ORGANIZATION_1 } from "./fake-buffer-http";
import {
	bufferCred,
	bufferCtx,
	bufferSecret,
	testBufferAdapter,
} from "./test-support";

const run = (
	organizations: Parameters<typeof createFakeBuffer>[0],
	organizationId?: string,
) => {
	const fake = createFakeBuffer({
		...organizations,
		knownAccessTokens: ["fake-access-0"],
	});
	const cred = bufferCred({
		secret: bufferSecret(organizationId ? { organizationId } : {}),
	});
	return {
		fake,
		result: testBufferAdapter.planLimits(
			bufferCtx({ fetch: fake.fetch }),
			cred,
		),
	};
};

describe("planLimits", () => {
	it("returns the chosen organization's channel limit in one call", async () => {
		const { fake, result } = run(
			{
				organizations: [
					{ id: "org-1", name: "A", limits: { channels: 3 } },
					{ id: "org-2", name: "B", limits: { channels: 10 } },
				],
			},
			"org-2",
		);
		expect(await result).toEqual({ channels: 10 });
		expect(fake.calls.filter((entry) => entry.operation)).toHaveLength(1);
	});

	it("needs an organization", async () => {
		const { fake, result } = run({});
		await expect(result).rejects.toMatchObject({
			name: "PermanentError",
			userMessage: CHOOSE_ORGANIZATION_FIRST,
		});
		expect(fake.calls).toHaveLength(0);
	});

	it("refuses when the organization is not in the answer", async () => {
		const { result } = run({ organizations: [ORGANIZATION_1] }, "org-9");
		await expect(result).rejects.toMatchObject({ name: "PermanentError" });
	});

	it("refuses when Buffer gives the organization no limits", async () => {
		const fake = createFakeBuffer({
			knownAccessTokens: ["fake-access-0"],
		});
		const nullLimits: typeof fetch = async (input, init) => {
			const response = await fake.fetch(input, init);
			const body: { data?: { account?: { organizations?: object[] } } } =
				await response.json();
			for (const entry of body.data?.account?.organizations ?? []) {
				Object.assign(entry, { limits: null });
			}
			return Response.json(body);
		};
		await expect(
			testBufferAdapter.planLimits(
				bufferCtx({ fetch: nullLimits }),
				bufferCred({ secret: bufferSecret({ organizationId: "org-1" }) }),
			),
		).rejects.toMatchObject({ name: "PermanentError" });
	});
});
