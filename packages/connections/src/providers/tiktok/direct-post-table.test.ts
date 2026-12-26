import { describe, expect, it } from "vitest";
import type { PostOptionField } from "../../contract/types";
import { createFakeTikTok, FAKE_TIKTOK_ACCOUNT_1 } from "./fake-tiktok";
import { describePostOptions } from "./post-options";
import {
	tiktokChannel,
	tiktokCred,
	tiktokCtx,
	tiktokEnv,
} from "./test-support";

type Rule = { field: string; equals: string | boolean };

/** The scheduler's rule: a hidden or missing boolean counts as false. */
function shown(
	field: PostOptionField,
	values: Record<string, string | boolean>,
): boolean {
	const rule: Rule | undefined = field.showWhen;
	if (rule === undefined) return true;
	const dependency = values[rule.field];
	if (rule.equals === false) return dependency !== true;
	return dependency === rule.equals;
}

function visible(
	fields: PostOptionField[],
	values: Record<string, string | boolean>,
): string[] {
	const resolved: Record<string, string | boolean> = {};
	for (const field of fields) {
		if (field.type === "boolean") resolved[field.id] = false;
	}
	for (const [id, value] of Object.entries(values)) resolved[id] = value;
	const result: string[] = [];
	for (const field of fields) {
		if (shown(field, resolved)) result.push(field.id);
		else if (field.type === "boolean") resolved[field.id] = false;
	}
	return result;
}

async function fieldsOf(audited: boolean): Promise<PostOptionField[]> {
	const fake = createFakeTikTok({
		otherTokens: FAKE_TIKTOK_ACCOUNT_1,
		creatorInfo: {
			privacy_level_options: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
		},
	});
	return describePostOptions(
		tiktokCtx({
			env: audited ? { ...tiktokEnv, TIKTOK_AUDITED: "1" } : tiktokEnv,
			fetch: fake.fetch,
		}),
		tiktokChannel,
		tiktokCred(),
	);
}

const MUSIC =
	"https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
const BRANDED = "https://www.tiktok.com/legal/page/global/bc-policy/en";

/** One entry per composer row of the "Direct Post UX" table in APP-REVIEW.md. */
const TABLE: {
	row: string;
	ids: string[];
	check: (f: PostOptionField[]) => void;
}[] = [
	{
		row: "Show the creator's nickname",
		ids: ["creator"],
		check: (f) =>
			expect(f.find((x) => x.id === "creator")).toMatchObject({
				type: "notice",
				text: "Posting to First Creator",
			}),
	},
	{
		row: "Check the video length against the creator's maximum",
		ids: ["maxDuration"],
		check: (f) =>
			expect(f.find((x) => x.id === "maxDuration")).toMatchObject({
				type: "notice",
				text: "Your TikTok account can post videos up to 10:00.",
			}),
	},
	{
		row: "Privacy dropdown with only TikTok's options and no default",
		ids: ["privacy"],
		check: (f) => {
			const privacy = f.find((x) => x.id === "privacy");
			expect(privacy).toMatchObject({ type: "select", required: true });
			expect(privacy).not.toHaveProperty("default");
		},
	},
	{
		row: "Comment, Duet, Stitch off by default",
		ids: ["allowComments", "allowDuet", "allowStitch"],
		check: (f) => {
			for (const id of ["allowComments", "allowDuet", "allowStitch"]) {
				expect(f.find((x) => x.id === id)).toMatchObject({
					type: "boolean",
					default: false,
				});
			}
		},
	},
	{
		row: "Commercial content toggle off by default, with Your brand and Branded content",
		ids: ["commercialContent", "ownBrand", "brandedContent"],
		check: (f) => {
			expect(f.find((x) => x.id === "commercialContent")).toMatchObject({
				type: "boolean",
				label: "Content disclosure setting",
				default: false,
			});
			for (const [id, label] of [
				["ownBrand", "Your brand"],
				["brandedContent", "Branded content"],
			]) {
				expect(f.find((x) => x.id === id)).toMatchObject({
					type: "boolean",
					label,
					showWhen: { field: "commercialContent", equals: true },
				});
			}
		},
	},
	{
		row: "Consent text with the Music Usage Confirmation, plus the Branded Content Policy when branded",
		ids: ["consentMusic", "consentBranded"],
		check: (f) => {
			expect(f.find((x) => x.id === "consentMusic")).toMatchObject({
				type: "notice",
				placement: "beforeSubmit",
				text: "By posting, you agree to TikTok's Music Usage Confirmation.",
				links: [{ text: "Music Usage Confirmation", href: MUSIC }],
			});
			expect(f.find((x) => x.id === "consentBranded")).toMatchObject({
				type: "notice",
				placement: "beforeSubmit",
				text: "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.",
				links: [
					{ text: "Branded Content Policy", href: BRANDED },
					{ text: "Music Usage Confirmation", href: MUSIC },
				],
			});
		},
	},
	{
		row: "Tell the creator that processing can take a few minutes",
		ids: ["processing"],
		check: (f) =>
			expect(f.find((x) => x.id === "processing")).toMatchObject({
				type: "notice",
				placement: "section",
				text: "After you publish, it may take a few minutes for your video to process and be visible on your profile.",
			}),
	},
];

describe("Direct Post UX table", () => {
	it("lists the fields in the order of the table", async () => {
		const fields = await fieldsOf(true);
		expect(fields.map((field) => field.id)).toEqual([
			"creator",
			"maxDuration",
			"privacy",
			"allowComments",
			"allowDuet",
			"allowStitch",
			"commercialContent",
			"ownBrand",
			"brandedContent",
			"processing",
			"consentMusic",
			"consentBranded",
		]);
	});

	it.each(TABLE)("$row", async ({ ids, check }) => {
		const fields = await fieldsOf(true);
		for (const id of ids) {
			expect(fields.map((field) => field.id)).toContain(id);
		}
		check(fields);
	});

	it("shows the disclosure choices only when commercial content is on, and one consent notice for each value of branded content", async () => {
		const fields = await fieldsOf(true);
		const off = visible(fields, {});
		expect(off).not.toContain("ownBrand");
		expect(off).not.toContain("brandedContent");
		expect(off).toContain("consentMusic");
		expect(off).not.toContain("consentBranded");

		const on = visible(fields, { commercialContent: true });
		expect(on).toContain("ownBrand");
		expect(on).toContain("brandedContent");
		expect(on).toContain("consentMusic");
		expect(on).not.toContain("consentBranded");

		const branded = visible(fields, {
			commercialContent: true,
			brandedContent: true,
		});
		expect(branded).not.toContain("consentMusic");
		expect(branded).toContain("consentBranded");
	});

	it("shows the music consent when branded content was on and commercial content is turned off", async () => {
		const fields = await fieldsOf(true);
		const hidden = visible(fields, {
			commercialContent: false,
			brandedContent: true,
		});
		expect(hidden).toContain("consentMusic");
		expect(hidden).not.toContain("consentBranded");
	});

	it("keeps every row's fields in unaudited mode", async () => {
		const ids = (await fieldsOf(false)).map((field) => field.id);
		for (const row of TABLE) {
			for (const id of row.ids) expect(ids).toContain(id);
		}
	});
});
