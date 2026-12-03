import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { handleDevDb } from "../dev-db";

export const Route = createFileRoute("/__dev/db")({
	server: { handlers: { GET: () => handleDevDb(env.DEV_ROUTES) } },
});
