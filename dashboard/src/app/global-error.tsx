"use client";

import "./globals.css";
import { CrashScreen } from "@/components/crash-screen";

/** The frame around the pages failed: this takes the place of all of it, the root layout included. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en">
      <body>
        <title>TrafficPi</title>
        <main>
          <CrashScreen error={error} />
        </main>
      </body>
    </html>
  );
}
