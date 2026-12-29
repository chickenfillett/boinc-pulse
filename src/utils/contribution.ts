import type { Project } from "../types/boinc";
import type {
  ContributionRule,
  ContributionRulesFile,
  ProjectContribution,
} from "../types/contribution";
import rawRules from "../data/contributionRules.json";

const RULES_FILE = rawRules as ContributionRulesFile;

export const CONTRIBUTION_RULES: ContributionRule[] = RULES_FILE.rules;
export const CONTRIBUTION_DEFAULT_RULE: ContributionRule =
  RULES_FILE.defaultRule;
export const CONTRIBUTION_RULES_UPDATED_AT = RULES_FILE.updatedAt;

export function normalizeHost(url: string): string {
  try {
    const raw = new URL(url).hostname.toLowerCase();
    return raw.replace(/^www\./, "");
  } catch {
    return url.trim().toLowerCase().replace(/^www\./, "");
  }
}

function hostMatches(host: string, alias: string): boolean {
  const a = alias.toLowerCase().replace(/^www\./, "");
  return host === a || host.endsWith(`.${a}`);
}

/** Find the most specific project rule for a BOINC master URL. */
export function findContributionRule(
  masterUrl: string,
  rules: ContributionRule[] = CONTRIBUTION_RULES,
  fallback: ContributionRule = CONTRIBUTION_DEFAULT_RULE,
): ContributionRule {
  const host = normalizeHost(masterUrl);
  if (!host) return fallback;

  const aliases: Array<{ rule: ContributionRule; alias: string }> = [];
  for (const rule of rules) {
    for (const alias of rule.hosts) {
      aliases.push({ rule, alias });
    }
  }
  aliases.sort((a, b) => b.alias.length - a.alias.length);

  const matched = aliases.find(({ alias }) => hostMatches(host, alias));
  return matched?.rule ?? fallback;
}

function positiveNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Convert opaque BOINC credit/task totals into a project-specific,
 * human-readable contribution measure.
 *
 * The reliable base is the number of completed tasks (`njobs_success`).
 * A rule may provide a fixed units-per-task multiplier for projects whose
 * public documentation gives one; otherwise 1 task is 1 named project unit.
 * Credits are retained for the basis drawer and sorting, never used as a
 * hidden multiplier without an explicit rule.
 */
export function computeContributions(
  projects: Project[],
  rules: ContributionRule[] = CONTRIBUTION_RULES,
  fallback: ContributionRule = CONTRIBUTION_DEFAULT_RULE,
): ProjectContribution[] {
  const rows: ProjectContribution[] = [];

  for (const project of projects) {
    const tasks = Math.floor(positiveNumber(project.njobs_success));
    const credit = positiveNumber(project.user_total_credit);
    if (tasks === 0 && credit === 0) continue;

    const rule = findContributionRule(project.master_url, rules, fallback);
    const unitsPerTask = positiveNumber(rule.unitsPerTask) || 1;
    const amount = tasks * unitsPerTask;
    const fallbackRow = rule.id === fallback.id;
    const rawName = (project.project_name ?? "").trim();
    const projectName =
      !fallbackRow && rule.name
        ? rule.name
        : rawName || normalizeHost(project.master_url) || project.master_url;

    rows.push({
      projectUrl: project.master_url,
      projectName,
      credit,
      tasks,
      amount,
      unitKey: rule.unitKey,
      ruleId: rule.id,
      unitsPerTask,
      approx: rule.confidence === "approx" || unitsPerTask !== 1,
      fallback: fallbackRow,
      sourceUrl: rule.sourceUrl,
      verifiedAt: rule.verifiedAt,
    });
  }

  rows.sort((a, b) => {
    if (b.credit !== a.credit) return b.credit - a.credit;
    if (b.tasks !== a.tasks) return b.tasks - a.tasks;
    return a.projectName.localeCompare(b.projectName);
  });
  return rows;
}

/** Exact integer formatting with thousands separators (not compact). */
export function formatContributionExact(
  value: number,
  locale = "en",
): string {
  if (!Number.isFinite(value)) return "0";
  const safeLocale = locale.replace(/_/g, "-");
  try {
    return new Intl.NumberFormat(safeLocale, {
      maximumFractionDigits: 0,
    }).format(Math.max(0, Math.round(value)));
  } catch {
    return String(Math.max(0, Math.round(value)));
  }
}

/** Compact formatting for large counts: 967 stays 967, 12500 becomes 1.3万 / 12.5K. */
export function formatContributionAmount(
  value: number,
  locale = "en",
): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.max(0, Math.round(value));
  const safeLocale = locale.replace(/_/g, "-");
  try {
    if (rounded < 10_000) {
      return new Intl.NumberFormat(safeLocale, {
        maximumFractionDigits: 0,
      }).format(rounded);
    }
    return new Intl.NumberFormat(safeLocale, {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(rounded);
  } catch {
    return String(rounded);
  }
}
