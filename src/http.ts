// An error a handler throws to answer with a status and a message the caller can act on.
export class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

// Sessions are signed with ADMIN_TOKEN, so signing in or accepting an invitation needs it.
export const SIGN_IN_OFF = "Set ADMIN_TOKEN to enable sign-in.";
