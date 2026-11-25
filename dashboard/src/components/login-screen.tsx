"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Logo } from "@/components/logo";
import { useSession } from "@/components/session";

/** The sentence under a failed sign-in. It never says which of the two was wrong. */
export function loginErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "That username or password is not right.";
    if (error.status === 429) {
      const minutes = Math.max(1, Math.ceil((error.retryAfterS ?? 60) / 60));
      return `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
    }
    if (error.status === 0) return "Cannot reach the server. Check that the Pi is on and try again.";
    if (error.status >= 500 && error.status !== 503) return "TrafficPi could not check the password. Try again in a moment.";
    return error.message;
  }
  return "Something went wrong. Try again.";
}

/** What is shown in place of the pages to someone who is not logged in. */
export function LoginScreen() {
  const { configured } = useSession();
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-4 py-10">
      <div className="mb-6 flex items-center gap-3">
        <Logo className="size-9 text-accent" />
        <h1 className="text-xl font-semibold">TrafficPi</h1>
      </div>
      <div className="rounded-xl border border-edge bg-surface p-5">
        <h2 className="mb-4 text-base font-semibold">Sign in</h2>
        {configured === false && (
          <p className="mb-4 rounded-lg border border-edge bg-sunken p-3 text-sm text-ink-2" role="note">
            No password has been set yet. On the Pi, run <code className="rounded bg-surface px-1 py-0.5 font-mono text-ink">uv run trafficpi-admin set-password</code>{" "}
            from the <code className="font-mono text-ink">backend</code> folder, then sign in here.
          </p>
        )}
        <SignInForm initialUsername="admin" />
      </div>
    </main>
  );
}

/**
 * The sign-in over a page whose session ended while it was open: the page stays as it is underneath, with
 * whatever was being edited on it, and cannot be reached until somebody has signed in.
 */
export function SignInAgain() {
  const { username } = useSession();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // A layout effect, because its cleanup runs while the dialog is still in the page: closing it there (and not
  // only taking it away) puts the focus back where it was.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>("input[type='password']")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="sign-in-again"
      // Escape is not a way past it; a browser may close it all the same, and then it is opened again.
      onCancel={(event) => event.preventDefault()}
      onClose={() => {
        const dialog = ref.current;
        if (dialog?.isConnected && !dialog.open) dialog.showModal();
      }}
      className="m-auto w-[min(24rem,calc(100vw-1.5rem))] rounded-xl border border-edge bg-surface p-5 text-ink shadow-xl backdrop:bg-black/60"
    >
      <h2 id={titleId} className="text-base font-semibold">
        Your session ended. Sign in again.
      </h2>
      <p className="mb-4 mt-1 text-sm text-ink-2">The page stays as it is, with any changes that are not saved yet.</p>
      <SignInForm initialUsername={username ?? "admin"} />
    </dialog>
  );
}

function SignInForm({ initialUsername }: { initialUsername: string }) {
  const { signIn } = useSession();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; refused: boolean } | null>(null);
  const errorId = useId();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(username, password);
    } catch (caught) {
      setError({ text: loginErrorMessage(caught), refused: caught instanceof ApiError && caught.status === 401 });
      setBusy(false);
    }
  }

  // Both boxes are marked, so that nothing says which of the two was wrong.
  const field = error?.refused ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return (
    <form onSubmit={submit} aria-label="Sign in">
      <div className="mb-4">
        <Label htmlFor="username">Username</Label>
        <Input
          id="username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          required
          {...field}
        />
      </div>
      <div className="mb-5">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
          {...field}
        />
      </div>
      <div className="min-h-6">
        {error && (
          <p id={errorId} role="alert" className="mb-5 text-sm font-medium text-ink">
            <span className="mr-1.5 inline-block size-2 rounded-full bg-critical align-middle" aria-hidden="true" />
            {error.text}
          </p>
        )}
      </div>
      <Button type="submit" variant="primary" className="w-full" busy={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
