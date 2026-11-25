"use client";

import { App } from "@/components/app";

/** What is around every page that needs the login. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <App>{children}</App>;
}
