"use client";

import { CrashScreen } from "@/components/crash-screen";

/** A page whose code failed: the header and the other pages stay. */
export default function PageError({ error }: { error: Error & { digest?: string } }) {
  return <CrashScreen error={error} />;
}
