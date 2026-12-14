import {
	ChannelNotFoundError,
	type createKeyRing,
	getAdapter,
	getChannel,
	PermanentError,
	type PostOptionField,
	providerDisplayName,
	ReconnectNeededError,
	withChannelCredential,
} from "@app/connections";
import { z } from "zod";
import {
	type OptionValues,
	PostOptionFields,
	type PostOptionsCheck,
	type PostOptionsLoad,
	visibleFields,
	visibleValues,
} from "./post-options-model";

type AdapterOf = typeof getAdapter;
type KeyRing = Awaited<ReturnType<typeof createKeyRing>>;

const GetPostOptionsInput = z.object({
	workspaceId: z.uuid(),
	channelId: z.uuid(),
});

/**
 * The option fields the channel's platform asks for, or the reason they could not load. The credential
 * stays here. Needs a database scope; the workspace id comes from the session.
 */
export async function getPostOptions(
	rawInput: { workspaceId: string; channelId: string },
	options: {
		env: Env;
		keyRing: KeyRing;
		requestId?: string;
		adapterOf?: AdapterOf;
	},
): Promise<PostOptionsLoad> {
	const parsed = GetPostOptionsInput.safeParse(rawInput);
	if (!parsed.success) {
		return { state: "blocked", message: "This account is not connected." };
	}
	const { workspaceId, channelId } = parsed.data;
	const adapterOf = options.adapterOf ?? getAdapter;
	let channel: Awaited<ReturnType<typeof getChannel>>;
	try {
		channel = await getChannel(workspaceId, channelId);
	} catch (error) {
		if (!(error instanceof ChannelNotFoundError)) throw error;
		return { state: "blocked", message: "This account is not connected." };
	}
	const name = providerDisplayName(channel.platform);
	try {
		const fields = await withChannelCredential<PostOptionField[]>(
			{
				env: options.env,
				keyRing: options.keyRing,
				...(options.requestId ? { requestId: options.requestId } : {}),
			},
			channelId,
			workspaceId,
			(_adapter, cred, ref, ctx) =>
				adapterOf(ref.provider, options.env).describePostOptions(
					ctx,
					ref,
					cred,
				),
		);
		return { state: "ok", fields };
	} catch (error) {
		if (error instanceof PermanentError) {
			return { state: "blocked", message: error.userMessage };
		}
		if (error instanceof ReconnectNeededError) {
			return {
				state: "reconnect",
				message: `Reconnect ${name} (${channel.handle}) first.`,
			};
		}
		return {
			state: "retry",
			message: `Could not load the options for ${channel.handle}.`,
		};
	}
}

const CheckPostOptionsInput = z.object({
	workspaceId: z.uuid(),
	channelId: z.uuid(),
	fields: PostOptionFields,
	values: z.record(
		z.string().max(100),
		z.union([z.string().max(2000), z.boolean()]),
	),
});

const NOT_CONNECTED: PostOptionsCheck = {
	errors: {},
	general: ["This account is not connected."],
	disabledChoices: {},
};

/**
 * Runs the channel's `postOptionsSchema` on the shown values and returns the messages by field id. For each
 * select it also tries every choice in place of the current value and marks the choice when that gives an
 * error on the select's own id. Makes no vendor call. Needs a database scope.
 */
export async function checkPostOptions(
	rawInput: {
		workspaceId: string;
		channelId: string;
		fields: PostOptionField[];
		values: OptionValues;
	},
	options: { env: Env; adapterOf?: AdapterOf },
): Promise<PostOptionsCheck> {
	const parsed = CheckPostOptionsInput.safeParse(rawInput);
	if (!parsed.success) {
		return {
			errors: {},
			general: ["These options are not valid."],
			disabledChoices: {},
		};
	}
	const { workspaceId, channelId, fields, values } = parsed.data;
	let channel: Awaited<ReturnType<typeof getChannel>>;
	try {
		channel = await getChannel(workspaceId, channelId);
	} catch (error) {
		if (!(error instanceof ChannelNotFoundError)) throw error;
		return NOT_CONNECTED;
	}
	const adapter = (options.adapterOf ?? getAdapter)(
		channel.provider,
		options.env,
	);
	const schema = adapter.postOptionsSchema(channel.platform);
	const shown = visibleValues(fields, values);
	const issuesOf = (candidate: OptionValues) => {
		const result = schema.safeParse(candidate);
		return result.success ? [] : result.error.issues;
	};

	const errors: Record<string, string> = {};
	const general: string[] = [];
	for (const issue of issuesOf(shown)) {
		const key = issue.path[0];
		if (key === undefined) general.push(issue.message);
		else if (errors[String(key)] === undefined)
			errors[String(key)] = issue.message;
	}

	const disabledChoices: Record<string, Record<string, string>> = {};
	for (const field of visibleFields(fields, values)) {
		if (field.type !== "select") continue;
		for (const choice of field.choices) {
			const issue = issuesOf({ ...shown, [field.id]: choice.value }).find(
				(found) => String(found.path[0]) === field.id,
			);
			if (!issue) continue;
			const forField = disabledChoices[field.id] ?? {};
			forField[choice.value] = issue.message;
			disabledChoices[field.id] = forField;
		}
	}
	return { errors, general, disabledChoices };
}
