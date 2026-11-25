/**
 * Whether somebody is signed in. `expired` is a session that was good while the page was open and is over
 * now: the page, and what is being edited on it, stays where it is under a sign-in.
 */
export type SessionStatus = "loading" | "anonymous" | "authenticated" | "expired" | "unreachable";

/** The server says that nobody is signed in. */
export function afterRefusal(status: SessionStatus): SessionStatus {
  return status === "authenticated" || status === "expired" ? "expired" : "anonymous";
}

/** The server could not be asked. Only a page that has nothing to show yet says so: the others keep what they have. */
export function afterUnreachable(status: SessionStatus): SessionStatus {
  return status === "loading" ? "unreachable" : status;
}
