import { env } from "cloudflare:workers";
import { PermanentError } from "@app/connections";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { buildMp4 } from "../../testing";
import { beginUpload } from "../store/begin-upload";
import { completeUpload } from "../store/complete-upload";
import { VideoNotFoundError } from "../store/errors";
import { uploadPart } from "../store/upload-part";
import { videoKey } from "../store/video-store";
import { VideoGoneError } from "./errors";
import { deriveMac, MediaLinkKeyError, verifyMac } from "./link-mac";
import { openVideoSource } from "./open-video-source";
import { LINK_LIFETIME_MS, publicLinkUrl, safeFileName } from "./public-link";
import { releasePublicLinks } from "./release-public-links";
import { servePublicLink } from "./serve-public-link";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

afterAll(() => users.cleanup());
afterEach(() => vi.restoreAllMocks());

const FILE = buildMp4({
	durationSeconds: 4,
	width: 640,
	height: 360,
	extraBytes: 5000,
});

async function readyVideo(
	workspaceId: string,
	fileName = "clip.mp4",
): Promise<string> {
	const profile = await getDb().query(
		"SELECT id FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	const begun = await beginUpload({
		env,
		workspaceId,
		profileId: profile.rows[0]?.id as string,
		fileName,
		sizeBytes: FILE.length,
	});
	const { etag } = await uploadPart({
		env,
		workspaceId,
		videoId: begun.videoId,
		partNumber: 1,
		contentLength: FILE.length,
		body: new Blob([FILE as BlobPart]).stream(),
	});
	await completeUpload({
		env,
		workspaceId,
		videoId: begun.videoId,
		parts: [{ partNumber: 1, etag }],
	});
	return begun.videoId;
}

function linkSegment(url: string): string {
	const parts = new URL(url).pathname.split("/");
	return parts[3] ?? "";
}

function get(
	url: string,
	init: { range?: string; method?: string; now?: Date } = {},
) {
	return servePublicLink({
		env,
		request: new Request(url, {
			method: init.method ?? "GET",
			headers: init.range ? { range: init.range } : {},
		}),
		link: linkSegment(url),
		...(init.now ? { now: init.now } : {}),
	});
}

async function urlFor(
	workspaceId: string,
	videoId: string,
	owner = "post-1",
	now?: Date,
) {
	return publicLinkUrl({
		env,
		workspaceId,
		videoId,
		linkOwner: owner,
		linkLabel: "Post one",
		...(now ? { now } : {}),
	});
}

function tamperMac(mac: string): string {
	const middle = Math.floor(mac.length / 2);
	const swapped = mac[middle] === "A" ? "B" : "A";
	return `${mac.slice(0, middle)}${swapped}${mac.slice(middle + 1)}`;
}

describe("publicUrl and the public route", () => {
	it("gives the same URL per (video, owner), another per owner, and serves bytes with no cookies", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const url = await urlFor(alice.workspaceId, videoId);
			expect(await urlFor(alice.workspaceId, videoId)).toBe(url);
			const other = await urlFor(alice.workspaceId, videoId, "post-2");
			expect(other).not.toBe(url);
			expect(url).toMatch(
				/^http:\/\/localhost:5173\/files\/public\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}\/clip\.mp4$/,
			);

			const full = await get(url);
			expect(full.status).toBe(200);
			expect(new Uint8Array(await full.arrayBuffer())).toEqual(FILE);
			expect(full.headers.get("content-type")).toBe("video/mp4");
			expect(full.headers.get("content-length")).toBe(String(FILE.length));
			expect(full.headers.get("accept-ranges")).toBe("bytes");
			expect(full.headers.get("cache-control")).toBe("no-store");
			expect(full.headers.get("x-content-type-options")).toBe("nosniff");

			const part = await get(url, { range: "bytes=10-19" });
			expect(part.status).toBe(206);
			expect(new Uint8Array(await part.arrayBuffer())).toEqual(
				FILE.slice(10, 20),
			);
			expect(part.headers.get("content-range")).toBe(
				`bytes 10-19/${FILE.length}`,
			);

			const past = await get(url, { range: `bytes=${FILE.length + 5}-` });
			expect(past.status).toBe(416);

			const head = await get(url, { method: "HEAD" });
			expect(head.status).toBe(200);
			expect(head.headers.get("content-length")).toBe(String(FILE.length));
			expect(head.headers.get("content-type")).toBe("video/mp4");
			expect(await head.text()).toBe("");
		}));

	it("answers the same 404 for a bad mac, changed id, another video's id, a released link and an expired link", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const a = await readyVideo(alice.workspaceId);
			const b = await readyVideo(alice.workspaceId);
			const urlA = await urlFor(alice.workspaceId, a);
			const urlB = await urlFor(alice.workspaceId, b, "post-b");
			const segA = linkSegment(urlA);
			const [idA = "", macA = ""] = segA.split(".");
			const [idB = ""] = linkSegment(urlB).split(".");
			const base = new URL(urlA);
			const withSegment = (segment: string) =>
				`${base.origin}/files/public/${segment}/clip.mp4`;

			const flipped = tamperMac(macA);
			const bad = [
				withSegment(`${idA}.${flipped}`),
				withSegment(
					`${idA.slice(0, -1)}${idA.endsWith("0") ? "1" : "0"}.${macA}`,
				),
				withSegment(`${idB}.${macA}`),
				withSegment("garbage"),
				withSegment(`${idA}.short`),
			];
			const refused = [];
			for (const u of bad) refused.push(await get(u));

			await releasePublicLinks({
				workspaceId: alice.workspaceId,
				linkOwner: "post-1",
			});
			refused.push(await get(urlA));

			const expiring = await urlFor(alice.workspaceId, a, "post-3");
			const later = new Date(Date.now() + LINK_LIFETIME_MS + 60_000);
			refused.push(await get(expiring, { now: later }));

			const bodies = new Set<string>();
			for (const r of refused) {
				expect(r.status).toBe(404);
				expect(r.headers.get("cache-control")).toBe("no-store");
				bodies.add(await r.text());
			}
			expect(bodies.size).toBe(1);
			expect((await get(urlB)).status).toBe(200);
		}));

	it("releases links, safe twice", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const first = await urlFor(alice.workspaceId, videoId, "post-r");
			await urlFor(alice.workspaceId, videoId, "post-keep");
			expect(
				await releasePublicLinks({
					workspaceId: alice.workspaceId,
					linkOwner: "post-r",
				}),
			).toBe(1);
			expect((await get(first)).status).toBe(404);
			expect(
				await releasePublicLinks({
					workspaceId: alice.workspaceId,
					linkOwner: "post-r",
				}),
			).toBe(0);
			const keep = await urlFor(alice.workspaceId, videoId, "post-keep");
			expect((await get(keep)).status).toBe(200);
		}));

	it("caps life at 24 hours after the last publicUrl call, and each call moves it", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const t0 = new Date("2030-01-01T00:00:00Z");
			const url = await urlFor(alice.workspaceId, videoId, "post-t", t0);
			const at = (ms: number) => new Date(t0.getTime() + ms);
			const MIN = 60_000;
			expect((await get(url, { now: at(LINK_LIFETIME_MS - MIN) })).status).toBe(
				200,
			);
			expect((await get(url, { now: at(LINK_LIFETIME_MS) })).status).toBe(404);

			const t1 = at(12 * 60 * MIN);
			expect(await urlFor(alice.workspaceId, videoId, "post-t", t1)).toBe(url);
			expect(
				(
					await get(url, {
						now: new Date(t1.getTime() + LINK_LIFETIME_MS - MIN),
					})
				).status,
			).toBe(200);
			expect(
				(await get(url, { now: new Date(t1.getTime() + LINK_LIFETIME_MS) }))
					.status,
			).toBe(404);
		}));

	it("a deleted video makes publicUrl throw PermanentError and the route 404", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const source = await openVideoSource({
				env,
				workspaceId: alice.workspaceId,
				videoId,
				linkOwner: "post-d",
				linkLabel: "Post d",
			});
			const url = await source.publicUrl();
			await getDb().query("DELETE FROM video WHERE id = $1", [videoId]);
			const error = await source.publicUrl().catch((e: unknown) => e);
			expect(error).toBeInstanceOf(PermanentError);
			expect(error).toBeInstanceOf(VideoGoneError);
			expect((error as PermanentError).userMessage).toBe(
				"The video is no longer in the library.",
			);
			expect((await get(url)).status).toBe(404);
		}));

	it("404s when the object is gone from storage behind a live link", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const url = await urlFor(alice.workspaceId, videoId);
			await env.MEDIA.delete(videoKey(alice.workspaceId, videoId));
			expect((await get(url)).status).toBe(404);
		}));

	it("another workspace cannot open a source or create a link", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const bob = await users.create("bob");
			const videoId = await readyVideo(alice.workspaceId);
			await expect(
				openVideoSource({
					env,
					workspaceId: bob.workspaceId,
					videoId,
					linkOwner: "x",
					linkLabel: "x",
				}),
			).rejects.toBeInstanceOf(VideoNotFoundError);
			await expect(urlFor(bob.workspaceId, videoId)).rejects.toBeInstanceOf(
				VideoGoneError,
			);
			const rows = await getDb().query(
				"SELECT 1 FROM video_public_link WHERE video_id = $1",
				[videoId],
			);
			expect(rows.rows.length).toBe(0);
		}));

	it("openVideoSource returns the full VideoSource and makes no storage call", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const get = vi.spyOn(env.MEDIA, "get");
			const head = vi.spyOn(env.MEDIA, "head");
			const source = await openVideoSource({
				env,
				workspaceId: alice.workspaceId,
				videoId,
				linkOwner: "post-s",
				linkLabel: "Post s",
			});
			expect(source).toMatchObject({
				sizeBytes: FILE.length,
				contentType: "video/mp4",
				durationSeconds: 4,
				width: 640,
				height: 360,
			});
			expect(typeof source.read).toBe("function");
			expect(get).not.toHaveBeenCalled();
			expect(head).not.toHaveBeenCalled();
			expect(await source.publicUrl()).toBe(await source.publicUrl());
		}));

	it("rejects a bad owner or label", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const open = (linkOwner: string, linkLabel = "ok") =>
				openVideoSource({
					env,
					workspaceId: alice.workspaceId,
					videoId,
					linkOwner,
					linkLabel,
				});
			await expect(open("")).rejects.toThrow();
			await expect(open("x".repeat(201))).rejects.toThrow();
			await expect(open("x".repeat(200))).resolves.toBeDefined();
			await expect(open("ok", "")).rejects.toThrow();
		}));

	it("logs ids and counts, never the mac or the URL", () =>
		users.inRequest(async () => {
			const alice = await users.create("alice");
			const videoId = await readyVideo(alice.workspaceId);
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const url = await urlFor(alice.workspaceId, videoId, "post-log");
			const seg = linkSegment(url);
			const [id = "", mac = ""] = seg.split(".");
			await get(url);
			await get(url.replace(mac, tamperMac(mac)));
			await releasePublicLinks({
				workspaceId: alice.workspaceId,
				linkOwner: "post-log",
			});
			await get(url);
			const lines = log.mock.calls.map((c) => String(c[0]));
			const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
			expect(events.map((e) => e.msg)).toEqual([
				"video_link_created",
				"video_link_refused",
				"video_link_released",
				"video_link_refused",
			]);
			expect(events[0]).toMatchObject({ linkId: id, videoId });
			expect(events[1]).toMatchObject({ reason: "bad_mac" });
			expect(events[2]).toMatchObject({ count: 1 });
			expect(events[3]).toMatchObject({ reason: "not_found", linkId: id });
			for (const line of lines) {
				expect(line).not.toContain(mac);
				expect(line).not.toContain("http");
				expect(line).not.toContain(videoKey(alice.workspaceId, videoId));
			}
		}));
});

describe("mac and file name", () => {
	const KEY = env.MEDIA_LINK_KEY;

	it("verifies only the mac of the same id", async () => {
		const mac = await deriveMac(KEY, "11111111-1111-4111-8111-111111111111");
		expect(
			await verifyMac(KEY, "11111111-1111-4111-8111-111111111111", mac),
		).toBe(true);
		expect(
			await verifyMac(KEY, "22222222-2222-4222-8222-222222222222", mac),
		).toBe(false);
		expect(
			await verifyMac(KEY, "11111111-1111-4111-8111-111111111111", ""),
		).toBe(false);
	});

	it("a Worker with a missing or short key fails with an error that names it", async () => {
		for (const key of [undefined, "", btoa("a".repeat(31))]) {
			await expect(deriveMac(key, "id")).rejects.toBeInstanceOf(
				MediaLinkKeyError,
			);
			await expect(deriveMac(key, "id")).rejects.toThrow(/MEDIA_LINK_KEY/);
		}
	});

	it("makes a safe file name and keeps the extension", () => {
		expect(safeFileName("My clip (final) é.mp4")).toBe("My-clip--final---.mp4");
		expect(safeFileName("a/b\\c?.webm")).toBe("a-b-c-.webm");
		const long = safeFileName(`${"x".repeat(300)}.mov`);
		expect(long.length).toBe(100);
		expect(long.endsWith(".mov")).toBe(true);
		expect(safeFileName("....")).toMatch(/^[A-Za-z0-9._-]+$/);
		expect(safeFileName("")).toBe("video");
		expect(safeFileName("noext")).toBe("noext");
	});
});
