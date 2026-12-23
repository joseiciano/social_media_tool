import {
	NEON_RESTORE_WINDOW,
	PRIVACY_POLICY_EFFECTIVE_DATE,
} from "./effective-dates";
import {
	Bullets,
	ExternalLink,
	LegalDocument,
	LegalSection,
	type LegalSectionHeading,
	MailLink,
	PageLink,
} from "./legal-text";

/** The eleven sections, in order. A unit test checks that each heading is on the page. */
export const PRIVACY_SECTIONS = [
	{ id: "who", heading: "Who runs the tool" },
	{ id: "collect", heading: "What we collect" },
	{ id: "use", heading: "How we use it" },
	{ id: "share", heading: "Who gets it" },
	{ id: "platforms", heading: "Each platform" },
	{ id: "protect", heading: "How we protect it" },
	{ id: "keep", heading: "How long we keep it and how to delete it" },
	{ id: "choices", heading: "Your choices" },
	{ id: "offered", heading: "Where the tool is offered, and age" },
	{ id: "cookies", heading: "Cookies and browser storage" },
	{ id: "changes", heading: "Changes" },
] as const satisfies readonly LegalSectionHeading[];

type Props = { operatorName: string; contactEmail: string };

export function PrivacyPolicy({ operatorName, contactEmail }: Props) {
	const [
		who,
		collect,
		use,
		share,
		platforms,
		protect,
		keep,
		choices,
		offered,
		cookies,
		changes,
	] = PRIVACY_SECTIONS;
	return (
		<LegalDocument
			title="Privacy Policy"
			effectiveDate={PRIVACY_POLICY_EFFECTIVE_DATE}
		>
			<LegalSection section={who} number={1}>
				<p>
					Social Media Tool is run by {operatorName}. In this policy, "we" means{" "}
					{operatorName}.
				</p>
				<p>
					Write to us at <MailLink email={contactEmail} />.
				</p>
			</LegalSection>

			<LegalSection section={collect} number={2}>
				<p>We collect only what the tool needs to work.</p>
				<Bullets>
					<li>
						Your tool account: your email address, which we also use as your
						name, and your password. We store the password only as a hash. For
						each session, we store its IP address and the browser user agent. We
						also use your IP address to limit repeated sign-in attempts.
					</li>
					<li>
						Your profiles: the names you give to the profiles that group your
						accounts.
					</li>
					<li>
						Each connected platform account: its id on the platform, its
						username and display name, and its sign-in tokens. We encrypt the
						tokens.
					</li>
					<li>
						What you give us: videos, captions, post settings and schedule
						times. We store each scheduled post, with its caption, settings,
						time, account and result, until you delete your account.
					</li>
					<li>
						What we read from the platforms: the id and link of each post we
						made. About 1 hour, 1 day, 7 days and 30 days after a post goes out
						(not at 1 hour for X), we read its view, like, comment and share
						counts. For YouTube, we also read the watch time, the average view
						duration and the share of the video that people watched, and the
						audience of your channel by age group and gender. These are
						aggregate figures from YouTube. No viewer is identified. We read the
						follower count of each account every day (every week for X).
					</li>
					<li>
						Service logs. They record the method, page path and status of each
						request. They never contain tokens or passwords.
					</li>
				</Bullets>
			</LegalSection>

			<LegalSection section={use} number={3}>
				<p>
					We use your data only to sign you in, to post the content you schedule
					to the accounts you choose at the times you choose, and to show you
					the metrics.
				</p>
				<p>
					We do not sell your data. We do not show ads. We do not build profiles
					of you. We do not use your content or your platform data to train AI
					models. Other users never see your data.
				</p>
			</LegalSection>

			<LegalSection section={share} number={4}>
				<p>
					The platform you post to gets the video, the caption and the settings
					of that post. Buffer gets them when you choose "Through Buffer".
				</p>
				<p>
					The tool runs on Cloudflare, which hosts it, stores videos and sends
					email. Neon hosts the database.
				</p>
				<p>Nobody else gets your data, except when the law requires it.</p>
			</LegalSection>

			<LegalSection section={platforms} number={5}>
				<p>
					For each platform, this is what the tool reads and writes, and where
					you remove its access.
				</p>
				<Bullets>
					<li>
						<strong>YouTube.</strong> The tool uses YouTube API Services. By
						using it with a YouTube account, you agree to the{" "}
						<ExternalLink href="https://www.youtube.com/t/terms">
							YouTube Terms of Service
						</ExternalLink>
						. Read the{" "}
						<ExternalLink href="https://policies.google.com/privacy">
							Google Privacy Policy
						</ExternalLink>
						. The tool's use of data it gets from Google APIs follows the{" "}
						<ExternalLink href="https://developers.google.com/terms/api-services-user-data-policy">
							Google API Services User Data Policy
						</ExternalLink>
						, including the Limited Use requirements. You can remove the tool's
						access at{" "}
						<ExternalLink href="https://myaccount.google.com/permissions">
							myaccount.google.com/permissions
						</ExternalLink>
						.
					</li>
					<li>
						<strong>TikTok.</strong> The tool reads your basic profile (id,
						display name and username), your follower count, and the counts of
						your public videos. It posts only the videos you schedule, with the
						privacy and interaction settings you choose. You can remove the
						tool's access in the TikTok app, under Settings and privacy, in the
						list of apps and services.
					</li>
					<li>
						<strong>X.</strong> The tool reads your profile (id, username and
						display name), your follower count, and the counts of the posts it
						made. It posts only what you schedule. You can remove the tool's
						access at{" "}
						<ExternalLink href="https://x.com/settings/connected_apps">
							x.com/settings/connected_apps
						</ExternalLink>
						.
					</li>
					<li>
						<strong>LinkedIn.</strong> The tool reads your profile (id and name)
						and the counts of the posts it made. It posts only what you
						schedule. LinkedIn gives the tool no way to remove its own access.
						You can remove it at{" "}
						<ExternalLink href="https://www.linkedin.com/psettings/permitted-services">
							linkedin.com/psettings/permitted-services
						</ExternalLink>
						.
					</li>
					<li>
						<strong>Bluesky.</strong> The tool reads your profile (handle and
						display name), your follower count, and the counts of the posts it
						made. It posts only what you schedule. You can remove the tool's
						access in the Bluesky app, in Settings, under Privacy and security.
					</li>
					<li>
						<strong>Buffer.</strong> The tool reads the channels and the plan
						limits of your Buffer account. It sends Buffer only the posts you
						schedule "Through Buffer". Buffer gives the tool no way to remove
						its own access. You can remove it in your Buffer account settings.
					</li>
				</Bullets>
			</LegalSection>

			<LegalSection section={protect} number={6}>
				<p>
					We encrypt platform tokens with AES-256-GCM before we store them. We
					store your password only as a hash. Every connection to the tool uses
					HTTPS.
				</p>
				<p>
					When a video needs a temporary public link so a platform can fetch it,
					we delete the link after the post goes out. A link also ends 24 hours
					after we last gave it to the platform.
				</p>
			</LegalSection>

			<LegalSection section={keep} number={7}>
				<p>
					When you disconnect an account, we remove our access at the platform
					where the platform allows it. Then we delete the account's tokens. If
					another connected account uses the same sign-in, we keep the tokens
					until you disconnect that account too. We also delete the metrics that
					we stored for that account and its posts: their view, like, comment
					and share counts, the YouTube figures and the follower history. This
					history is kept until you disconnect the account, and then it is
					deleted at once, or until you delete your account. A platform's own
					rules on stored data also apply. For YouTube, see the YouTube API
					Services Terms of Service.
				</p>
				<p>
					"Delete account" in Settings deletes your workspace and everything in
					it: your profiles, accounts, videos, posts, the metric history of your
					accounts and posts, settings and sessions. Posts that are still
					scheduled are cancelled and do not go out. It also removes our access
					at each platform where the platform allows it. The deletion runs in
					the background, and you are signed out at once.
				</p>
				<p>
					Our database provider also makes backups. A backup expires after the
					restore window of our database project:{" "}
					<strong>{NEON_RESTORE_WINDOW}</strong>. Data that you deleted can stay
					in a backup until then.
				</p>
			</LegalSection>

			<LegalSection section={choices} number={8}>
				<p>You can delete your account at any time in Settings.</p>
				<p>
					To ask for a copy of your data, or to correct it, write to{" "}
					<MailLink email={contactEmail} />.
				</p>
			</LegalSection>

			<LegalSection section={offered} number={9}>
				<p>The tool is not offered in the EU, the EEA or the UK.</p>
				<p>
					The tool is not for anyone under 13. It is also not for anyone under
					the minimum age of a platform they connect. When we learn that a user
					is under 13, we delete their account.
				</p>
			</LegalSection>

			<LegalSection section={cookies} number={10}>
				<p>
					We set one cookie to keep you signed in. It lasts 30 days. When you
					connect the wrong account while you reconnect another one, we set a
					second cookie that lasts 2 minutes. It holds the username of the
					account you connected, so that we can show it to you.
				</p>
				<p>
					We store your choice of light or dark mode in your browser storage. It
					stays on your device.
				</p>
				<p>
					We use no tracking cookies and no advertising cookies. So there is no
					cookie banner.
				</p>
			</LegalSection>

			<LegalSection section={changes} number={11}>
				<p>
					We post changes on this page with a new effective date. Read also the{" "}
					<PageLink href="/terms">Terms of Service</PageLink>.
				</p>
			</LegalSection>
		</LegalDocument>
	);
}
