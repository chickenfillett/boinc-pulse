/**
 * Offline cards for well-known BOINC projects: official English display
 * names (untranslated) plus short Chinese research summaries.
 *
 * Why offline: the project APIs (`all_project_list.xml`, per-project
 * `project.xml`) are frequently unreachable or rate-limited, which made the
 * "what is this project even researching?" question unanswerable exactly when
 * the network was down. A static catalog answers it instantly and never lies by
 * omission — an unknown project simply shows no card.
 */
import catalog from "../data/projects.zh.json";

export interface ProjectCard {
  /** Official display name (English; WCG for World Community Grid). */
  name: string;
  /** Short label for tight layouts. */
  short: string;
  /** What the project actually researches, in Chinese. */
  about: string;
  /** Official site, for a one-click jump. */
  home: string;
}

type Catalog = Record<string, Omit<ProjectCard, "home"> & { home: string }>;

const CARDS = catalog as Catalog;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

/**
 * Resolve a project card from a BOINC master URL.
 * Exact host match first, then a suffix match so sub-domains and mirrors
 * (`boinc.example.org`, `www.example.org`) still resolve.
 */
export function lookupProjectCard(
  masterUrl: string | null | undefined,
): ProjectCard | null {
  if (!masterUrl) return null;
  const host = hostOf(masterUrl);
  if (!host) return null;

  const exact = CARDS[host];
  if (exact) return { ...exact };

  const keys = Object.keys(CARDS).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (host === key || host.endsWith(`.${key}`) || host.includes(key)) {
      return { ...CARDS[key] };
    }
  }
  return null;
}

/** Catalog name when known, otherwise the raw name. */
export function displayProjectName(
  masterUrl: string | null | undefined,
  fallback: string,
): string {
  return lookupProjectCard(masterUrl)?.name ?? fallback;
}


/**
 * Canonical, untranslated project name for tables and cards.
 * Known projects keep their official English names (WCG for both
 * World Community Grid and climateprediction.net); unknown projects keep
 * the name reported by the BOINC client.
 */
export function canonicalProjectName(
  masterUrl: string | null | undefined,
  fallback: string,
): string {
  const host = hostOf(masterUrl ?? "");
  if (
    host === "climateprediction.net" ||
    host.endsWith(".climateprediction.net") ||
    host === "worldcommunitygrid.org" ||
    host.endsWith(".worldcommunitygrid.org")
  ) {
    return "WCG";
  }
  const card = lookupProjectCard(masterUrl);
  if (card) return card.name;
  const raw = fallback.trim();
  if (
    /^climateprediction\.net$/i.test(raw) ||
    /^world community grid$/i.test(raw) ||
    /^worldcommunitygrid\.org$/i.test(raw)
  ) {
    return "WCG";
  }
  return fallback;
}

/**
 * Build the "open my account on the project site" link.
 *
 * There is no single URL scheme across BOINC projects: WCG uses
 * `/member/<name>`, most stock projects use `/show_user.php?userid=<id>`, and
 * some only expose a host page. Rather than guess and land on a 404, prefer the
 * official home page and let the user navigate — a link that always works beats
 * a deep link that sometimes does not.
 */
export function projectHomeLink(masterUrl: string): string | null {
  const card = lookupProjectCard(masterUrl);
  if (card) return card.home;
  try {
    const url = new URL(masterUrl);
    return `${url.protocol}//${url.hostname}/`;
  } catch {
    return null;
  }
}
