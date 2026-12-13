import { realWebm } from "@app/media/testing";
import {
	createProfileFor,
	deletePublicLinks,
	expect,
	expectSignedInAs,
	publicLinkFor,
	test,
} from "./fixtures";

const PASSWORD = "correct horse battery";

test("a public link serves the video with no sign-in, and stops once released", async ({
	page,
	playwright,
	baseURL,
}) => {
	const email = `e2e-${crypto.randomUUID()}@example.test`;
	await page.goto("/sign-up");
	await page.waitForLoadState("networkidle");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page).toHaveURL("/channels");
	await expectSignedInAs(page, email);
	await page.waitForLoadState("networkidle");
	await createProfileFor(email, "Cooking");
	await page.goto("/media");
	await page.waitForLoadState("networkidle");
	await page.getByRole("button", { name: "Upload video" }).click();
	const [chooser] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("menuitem", { name: "Cooking" }).click(),
	]);
	await chooser.setFiles({
		name: "clip.webm",
		mimeType: "video/webm",
		buffer: Buffer.from(realWebm),
	});
	await expect(page.getByText("Uploaded clip.webm.")).toBeVisible();

	const owner = `e2e-${crypto.randomUUID()}`;
	const url = await publicLinkFor(email, baseURL ?? "", owner);
	const anonymous = await playwright.request.newContext();
	try {
		const ranged = await anonymous.get(url, {
			headers: { range: "bytes=0-99" },
		});
		expect(ranged.status()).toBe(206);
		expect((await ranged.body()).length).toBe(100);
		expect(ranged.headers()["content-type"]).toBe("video/webm");
		expect(ranged.headers()["cache-control"]).toBe("no-store");
		const head = await anonymous.head(url);
		expect(head.status()).toBe(200);
		expect(head.headers()["content-length"]).toBe(String(realWebm.length));

		await deletePublicLinks(owner);
		expect((await anonymous.get(url)).status()).toBe(404);
	} finally {
		await anonymous.dispose();
	}
});
