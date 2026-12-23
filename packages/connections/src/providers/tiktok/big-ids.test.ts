import { describe, expect, it } from "vitest";
import { postIdsOf, quotePostIds, quoteVideoIds } from "./big-ids";

const parse = (text: string) => JSON.parse(quotePostIds(text));

describe("quotePostIds", () => {
	it("keeps an id above 2^53 exactly", () => {
		const body = parse(
			'{"data":{"publicaly_available_post_id":[7123456789012345678]}}',
		);
		expect(body.data.publicaly_available_post_id).toEqual([
			"7123456789012345678",
		]);
	});

	it("keeps a list of two ids in order", () => {
		const body = parse(
			'{"data":{"publicaly_available_post_id":[7123456789012345678, 7123456789012345679]}}',
		);
		expect(postIdsOf(body.data.publicaly_available_post_id)).toEqual([
			"7123456789012345678",
			"7123456789012345679",
		]);
	});

	it("leaves an empty list and a missing key alone", () => {
		expect(parse('{"data":{"publicaly_available_post_id":[]}}')).toEqual({
			data: { publicaly_available_post_id: [] },
		});
		expect(parse('{"data":{"status":"X"}}')).toEqual({ data: { status: "X" } });
	});

	it("reads the corrected spelling and a lone number", () => {
		expect(
			parse('{"publicly_available_post_id":[7123456789012345678]}')
				.publicly_available_post_id,
		).toEqual(["7123456789012345678"]);
		expect(
			parse('{"publicaly_available_post_id":7123456789012345678,"a":1}'),
		).toEqual({ publicaly_available_post_id: "7123456789012345678", a: 1 });
	});

	it("does not touch numbers under other keys or already quoted ids", () => {
		expect(parse('{"x":[7123456789012345678]}').x[0]).not.toBe(
			"7123456789012345678",
		);
		expect(
			parse('{"publicaly_available_post_id":["7123456789012345678"]}')
				.publicaly_available_post_id,
		).toEqual(["7123456789012345678"]);
	});
});

describe("postIdsOf", () => {
	it("keeps digit strings only", () => {
		expect(postIdsOf(["123", 5, "a/b", "../x"])).toEqual(["123"]);
		expect(postIdsOf(undefined)).toEqual([]);
		expect(postIdsOf("77")).toEqual(["77"]);
	});
});

describe("quoteVideoIds", () => {
	it("quotes a bare id above 2^53 and leaves counts alone", () => {
		const body = JSON.parse(
			quoteVideoIds(
				'{"data":{"videos":[{"id":7123456789012345678,"view_count":12}]}}',
			),
		);
		expect(body.data.videos[0]).toEqual({
			id: "7123456789012345678",
			view_count: 12,
		});
	});

	it("keeps an id that is already a string", () => {
		expect(
			JSON.parse(quoteVideoIds('{"videos":[{"id":"7123456789012345678"}]}')),
		).toEqual({ videos: [{ id: "7123456789012345678" }] });
	});
});
