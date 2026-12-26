import { getDb, withTransaction } from "@app/db";
import { z } from "zod";

export const PROFILE_COLORS = [
	"emerald",
	"violet",
	"amber",
	"sky",
	"rose",
] as const;

export type ProfileColor = (typeof PROFILE_COLORS)[number];

export const PROFILE_NAME_MAX = 40;

const UNIQUE_VIOLATION = "23505";

export const CreateProfileInput = z.object({
	name: z.string().trim().min(1).max(PROFILE_NAME_MAX),
});

export const Profile = z.object({
	id: z.uuid(),
	name: z.string(),
	color: z.enum(PROFILE_COLORS),
	accountCount: z.number().int().nonnegative(),
});

export type Profile = z.infer<typeof Profile>;

const ProfileRow = Profile.omit({ accountCount: true });

export class InvalidProfileNameError extends Error {
	readonly code = "INVALID_PROFILE_NAME";

	constructor() {
		super(`Profile name must be 1 to ${PROFILE_NAME_MAX} characters`);
		this.name = "InvalidProfileNameError";
	}
}

export class DuplicateProfileNameError extends Error {
	readonly code = "DUPLICATE_PROFILE_NAME";

	constructor() {
		super("A profile with this name already exists");
		this.name = "DuplicateProfileNameError";
	}
}

/** The profile does not exist in the session workspace (another workspace's id looks the same). */
export class ProfileNotFoundError extends Error {
	readonly code = "PROFILE_NOT_FOUND";

	constructor() {
		super("Profile not found");
		this.name = "ProfileNotFoundError";
	}
}

/**
 * The workspace's profiles in creation order. The account count is the number of
 * `channel` rows of each profile, read with a join so this package does not import
 * `@app/connections`.
 */
export async function listProfiles(workspaceId: string): Promise<Profile[]> {
	const result = await getDb().query(
		`SELECT p.id, p.name, p.color, count(c.id)::int AS account_count
		FROM profile p
		LEFT JOIN channel c ON c.profile_id = p.id AND c.workspace_id = p.workspace_id
		WHERE p.workspace_id = $1
		GROUP BY p.id
		ORDER BY p.created_at, p.id`,
		[workspaceId],
	);
	return z
		.array(ProfileRow.extend({ account_count: z.number().int() }))
		.parse(result.rows)
		.map(({ account_count, ...row }) => ({
			...row,
			accountCount: account_count,
		}));
}

/**
 * Create a profile. The color is palette[(profiles already in the workspace) mod 5].
 * The workspace row is locked first, so two concurrent calls take turns and see each
 * other's insert; the count and the insert are one statement.
 */
export async function createProfile(
	workspaceId: string,
	input: { name: string },
): Promise<Profile> {
	const parsed = CreateProfileInput.safeParse(input);
	if (!parsed.success) throw new InvalidProfileNameError();
	try {
		return await withTransaction(async (tx) => {
			await tx.query(`SELECT id FROM workspace WHERE id = $1 FOR UPDATE`, [
				workspaceId,
			]);
			const result = await tx.query(
				`INSERT INTO profile (workspace_id, name, color)
				SELECT $1::uuid, $2::text, ($3::text[])[count(*)::int % $4::int + 1]
				FROM profile WHERE workspace_id = $1
				RETURNING id, name, color`,
				[
					workspaceId,
					parsed.data.name,
					[...PROFILE_COLORS],
					PROFILE_COLORS.length,
				],
			);
			return { ...ProfileRow.parse(result.rows[0]), accountCount: 0 };
		});
	} catch (error) {
		if (
			typeof error === "object" &&
			error !== null &&
			"code" in error &&
			error.code === UNIQUE_VIOLATION
		) {
			throw new DuplicateProfileNameError();
		}
		throw error;
	}
}

/** The confirmation line for account deletion. Returns no line when the workspace has no profiles. */
export async function summarizeProfiles(
	workspaceId: string,
): Promise<string[]> {
	const result = await getDb().query(
		"SELECT count(*)::int AS count FROM profile WHERE workspace_id = $1",
		[workspaceId],
	);
	const count: number = result.rows[0]?.count ?? 0;
	if (count === 0) return [];
	return [
		count === 1 ? "1 profile is deleted." : `${count} profiles are deleted.`,
	];
}
