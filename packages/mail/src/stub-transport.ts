import type { MailMessage, MailTransport } from "./mail-transport";

const MAX_RECORDED = 50;

const outbox: MailMessage[] = [];

/** Local dev and tests only: prints each email to the terminal and records it in memory. */
export function createStubTransport(): MailTransport {
	return {
		async send(message) {
			outbox.push(message);
			if (outbox.length > MAX_RECORDED) outbox.shift();
			console.log(
				`[mail stub]\nTo: ${message.to}\nSubject: ${message.subject}\n\n${message.body}`,
			);
		},
	};
}

/** Emails the stub recorded in this isolate, oldest first. */
export function sentStubMail(): readonly MailMessage[] {
	return [...outbox];
}

export function clearStubMail(): void {
	outbox.length = 0;
}
