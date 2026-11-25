/** The pages of the dashboard, in the order of the navigation. */
export interface PageInfo {
  /** With a trailing slash: the export writes each page as a folder with an index.html. */
  href: string;
  label: string;
}

/** The pages there are, and the order they are listed in. */
export const PAGES: readonly PageInfo[] = [
  { href: "/", label: "Live" },
  { href: "/review/", label: "Review" },
  { href: "/data/", label: "Data" },
  { href: "/setup/", label: "Setup" },
  { href: "/system/", label: "System" },
];

const withoutTrailingSlash = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, "") : path) || "/";

/**
 * Whether `href` is the page that `pathname` is on. A page owns its own address and anything
 * below it (`/review/` also covers `/review/2026-10-09/`), except the first, which is only `/`.
 */
export function isCurrentPage(pathname: string, href: string): boolean {
  const here = withoutTrailingSlash(pathname);
  const page = withoutTrailingSlash(href);
  return page === "/" ? here === "/" : here === page || here.startsWith(`${page}/`);
}

/** The page the address belongs to, if it is one of ours. */
export function currentPage(pathname: string): PageInfo | undefined {
  return PAGES.find((page) => isCurrentPage(pathname, page.href));
}

/**
 * The section of a long page that is being read: the last one whose top has passed a line a third of
 * the way down the window. At the very top of the page it is the first, however short that one is, and at the very
 * bottom the last, which is too short to reach the line.
 */
export function currentSection(
  sections: readonly { id: string; top: number }[],
  view: { scrollY: number; height: number; pageHeight: number },
): string | undefined {
  if (sections.length === 0) return undefined;
  if (view.scrollY <= 1) return sections[0]?.id;
  if (view.scrollY + view.height >= view.pageHeight - 2) return sections.at(-1)?.id;
  const line = view.height * 0.3;
  return (sections.filter((section) => section.top <= line).at(-1) ?? sections[0])?.id;
}
