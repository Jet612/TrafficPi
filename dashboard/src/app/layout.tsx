import type { Metadata, Viewport } from "next";
import "./globals.css";

/** What the browser and a search engine are told of every page. */
export const metadata: Metadata = {
  title: { default: "TrafficPi", template: "%s · TrafficPi" },
  description: "Traffic counts from a camera on a Raspberry Pi.",
  // A private dashboard: nothing here should be indexed.
  robots: { index: false, follow: false },
};

/** How wide the page is on a phone, and the colour of the browser's own bar. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f9f9f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0d0d0d" },
  ],
};

/** The document that every page is in. */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
