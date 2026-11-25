import { describe, expect, it } from "vitest";
import { afterRefusal, afterUnreachable, type SessionStatus } from "./session-status";

describe("the session's status", () => {
  it("keeps the page under a sign-in when a session that was good is over", () => {
    expect(afterRefusal("authenticated")).toBe("expired");
    expect(afterRefusal("expired")).toBe("expired");
    expect((["loading", "anonymous", "unreachable"] as SessionStatus[]).map(afterRefusal)).toEqual(["anonymous", "anonymous", "anonymous"]);
  });

  it("takes the page away for an unreachable server only while there is nothing on it", () => {
    expect(afterUnreachable("loading")).toBe("unreachable");
    expect(afterUnreachable("unreachable")).toBe("unreachable");
    for (const status of ["authenticated", "expired", "anonymous"] as const) expect(afterUnreachable(status)).toBe(status);
  });
});
