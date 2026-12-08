import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import {
	handleFakeAuthorizeGet,
	handleFakeAuthorizePost,
} from "../dev-fake-platform";

export const Route = createFileRoute("/__dev/fake-oauth/authorize")({
	server: {
		handlers: {
			GET: ({ request }) => handleFakeAuthorizeGet(env, new URL(request.url)),
			POST: ({ request }) => handleFakeAuthorizePost(env, request),
		},
	},
});
