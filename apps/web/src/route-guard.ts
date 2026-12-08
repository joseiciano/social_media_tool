import { redirect } from "@tanstack/react-router";
import { getMySession } from "./session-fn";

/** beforeLoad for protected pages: the session, or a redirect to sign-in that remembers the page. */
export async function requireSignedIn(location: { href: string }) {
	try {
		return await getMySession();
	} catch (error) {
		if (error instanceof Response && error.status === 401) {
			throw redirect({ to: "/sign-in", search: { redirect: location.href } });
		}
		throw error;
	}
}
