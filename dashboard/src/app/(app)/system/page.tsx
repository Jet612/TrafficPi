import type { Metadata } from "next";
import { DriftCard } from "@/components/drift-card";
import { HealthCard } from "@/components/health-card";
import { MailSummary } from "@/components/mail-summary";
import { SystemCard } from "@/components/system-card";
import { ThrottleBanner } from "@/components/throttle-banner";

/** The page's title. */
export const metadata: Metadata = { title: "System" };

/** How the Pi, the camera's view and the daily email are. */
export default function SystemPage() {
  return (
    <div className="grid grid-cols-1 gap-4">
      <h1 className="sr-only">System</h1>
      <ThrottleBanner />
      <SystemCard />
      <HealthCard />
      <DriftCard />
      <MailSummary />
    </div>
  );
}
