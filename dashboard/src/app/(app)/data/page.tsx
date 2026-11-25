import type { Metadata } from "next";
import { DataPage } from "@/components/data-page";

/** The page's title. */
export const metadata: Metadata = { title: "Data" };

/** The Data page. */
export default function Page() {
  return <DataPage />;
}
