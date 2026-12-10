import { TERMS_EFFECTIVE_DATE } from "./effective-dates";
import {
	Bullets,
	ExternalLink,
	LegalDocument,
	LegalSection,
	type LegalSectionHeading,
	MailLink,
	PageLink,
} from "./legal-text";

/** The ten sections, in order. A unit test checks that each heading is on the page. */
export const TERMS_SECTIONS = [
	{ id: "who", heading: "Who runs the tool" },
	{ id: "who-can-use", heading: "Who can use it" },
	{ id: "account", heading: "Your account" },
	{ id: "content", heading: "Your content" },
	{ id: "platform-rules", heading: "Platform rules" },
	{ id: "not-allowed", heading: "What is not allowed" },
	{ id: "service", heading: "The service" },
	{ id: "ending", heading: "Ending your account" },
	{ id: "disputes", heading: "Disputes" },
	{ id: "changes", heading: "Changes and contact" },
] as const satisfies readonly LegalSectionHeading[];

type Props = { operatorName: string; contactEmail: string };

export function TermsOfService({ operatorName, contactEmail }: Props) {
	const [
		who,
		whoCanUse,
		account,
		content,
		platformRules,
		notAllowed,
		service,
		ending,
		disputes,
		changes,
	] = TERMS_SECTIONS;
	return (
		<LegalDocument
			title="Terms of Service"
			effectiveDate={TERMS_EFFECTIVE_DATE}
		>
			<LegalSection section={who} number={1}>
				<p>
					Social Media Tool is run by {operatorName}. In these Terms, "we" means{" "}
					{operatorName}.
				</p>
				<p>
					When you use the tool, you accept these Terms. Read also the{" "}
					<PageLink href="/privacy">Privacy Policy</PageLink>.
				</p>
			</LegalSection>

			<LegalSection section={whoCanUse} number={2}>
				<p>You can use the tool if all of these are true:</p>
				<Bullets>
					<li>You are 13 or older.</li>
					<li>You are old enough to use each platform you connect.</li>
					<li>You are not in the EU, the EEA or the UK.</li>
				</Bullets>
			</LegalSection>

			<LegalSection section={account} number={3}>
				<p>
					Keep your password safe. You are responsible for what happens in your
					account.
				</p>
				<p>Each account has one workspace.</p>
			</LegalSection>

			<LegalSection section={content} number={4}>
				<p>You own your content.</p>
				<p>
					You give us the right to store your content and to send it to the
					platforms you choose. We use this right only to run the tool.
				</p>
				<p>You must have the rights to everything you post.</p>
			</LegalSection>

			<LegalSection section={platformRules} number={5}>
				<p>You must follow the terms of each platform you connect.</p>
				<p>
					By connecting a YouTube account, you agree to be bound by the{" "}
					<ExternalLink href="https://www.youtube.com/t/terms">
						YouTube Terms of Service
					</ExternalLink>
					.
				</p>
				<Bullets>
					<li>
						<ExternalLink href="https://www.tiktok.com/legal/page/global/terms-of-service/en">
							TikTok Terms of Service
						</ExternalLink>
					</li>
					<li>
						<ExternalLink href="https://x.com/en/tos">
							X Terms of Service
						</ExternalLink>
					</li>
					<li>
						<ExternalLink href="https://www.linkedin.com/legal/user-agreement">
							LinkedIn User Agreement
						</ExternalLink>
					</li>
					<li>
						<ExternalLink href="https://bsky.social/about/support/tos">
							Bluesky Terms of Service
						</ExternalLink>
					</li>
					<li>
						<ExternalLink href="https://buffer.com/legal/terms">
							Buffer Terms
						</ExternalLink>
					</li>
				</Bullets>
				<p>
					A platform can refuse, delay, limit or remove a post. The tool cannot
					override that.
				</p>
			</LegalSection>

			<LegalSection section={notAllowed} number={6}>
				<p>You must not use the tool for any of these:</p>
				<Bullets>
					<li>Spam.</li>
					<li>Posts that you do not have the rights to.</li>
					<li>Content that is against the rules of a platform.</li>
					<li>Attempts to get around the limits of a platform.</li>
					<li>Attacks on the tool.</li>
				</Bullets>
			</LegalSection>

			<LegalSection section={service} number={7}>
				<p>
					We provide the tool as it is. We do not promise that every post goes
					out on time.
				</p>
				<p>Our liability is limited as far as the law allows.</p>
			</LegalSection>

			<LegalSection section={ending} number={8}>
				<p>You can delete your account at any time in Settings.</p>
				<p>We can suspend an account that breaks these Terms.</p>
			</LegalSection>

			<LegalSection section={disputes} number={9}>
				<p>
					These Terms are governed by the laws of the State of Illinois, without
					regard to its conflict of law rules. Any dispute goes to the state or
					federal courts located in Illinois.
				</p>
			</LegalSection>

			<LegalSection section={changes} number={10}>
				<p>
					We post changes on this page. A new version applies from its effective
					date.
				</p>
				<p>
					Questions about these Terms: <MailLink email={contactEmail} />.
				</p>
			</LegalSection>
		</LegalDocument>
	);
}
