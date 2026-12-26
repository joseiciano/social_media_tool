export type MailMessage = {
	to: string;
	subject: string;
	/** Plain-text body. A reset email carries the reset link here. */
	body: string;
};

/** The one mail interface. A real transport (Cloudflare Email Service) implements it later. */
export type MailTransport = {
	send(message: MailMessage): Promise<void>;
};
