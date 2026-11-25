import type { Metadata } from "next";
import { StopsCard } from "@/components/stops-card";

/** The page's title. */
export const metadata: Metadata = { title: "Review" };

/** The passes at the stop signs, to look at and to review. */
export default function ReviewPage() {
  return (
    <div className="grid grid-cols-1 gap-4">
      <h1 className="sr-only">Review</h1>
      <StopsCard />
    </div>
  );
}
