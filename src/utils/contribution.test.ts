import { describe, it, expect } from "vitest";
import type { Project } from "../types/boinc";
import type { ContributionRule } from "../types/contribution";
import {
  CONTRIBUTION_DEFAULT_RULE,
  CONTRIBUTION_RULES,
  CONTRIBUTION_RULES_UPDATED_AT,
  computeContributions,
  findContributionRule,
  formatContributionAmount,
  formatContributionExact,
  normalizeHost,
} from "./contribution";
import catalog from "../data/projects.zh.json";
import en from "../i18n/locales/en.json";
import zhCN from "../i18n/locales/zh_CN.json";

function project(overrides: Partial<Project> = {}): Project {
  return {
    master_url: "https://example.org/",
    project_name: "Example",
    user_name: "tester",
    team_name: "",
    user_total_credit: 0,
    user_expavg_credit: 0,
    host_total_credit: 0,
    host_expavg_credit: 0,
    suspended_via_gui: false,
    dont_request_more_work: false,
    attached_via_acct_mgr: false,
    resource_share: 100,
    hostid: 1,
    disk_usage: 0,
    nrpc_failures: 0,
    min_rpc_time: 0,
    download_backoff: 0,
    upload_backoff: 0,
    sched_rpc_pending: 0,
    scheduler_rpc_in_progress: false,
    sched_priority: 0,
    duration_correction_factor: 1,
    last_rpc_time: 0,
    njobs_success: 0,
    njobs_error: 0,
    venue: "",
    gui_urls: [],
    ...overrides,
  };
}

describe("contribution rule table integrity", () => {
  it("has a versioned table and a generic fallback rule", () => {
    expect(CONTRIBUTION_RULES_UPDATED_AT).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(CONTRIBUTION_DEFAULT_RULE.id).toBe("generic");
    expect(CONTRIBUTION_DEFAULT_RULE.confidence).toBe("fallback");
    expect(CONTRIBUTION_DEFAULT_RULE.unitKey).toBe("genericTask");
  });

  it("gives every rule a unique id, valid host, unit key and source", () => {
    const ids = new Set<string>();
    const unitKeys = new Set<string>();

    for (const rule of CONTRIBUTION_RULES) {
      expect(rule.id).toBeTruthy();
      expect(ids.has(rule.id)).toBe(false);
      ids.add(rule.id);

      expect(rule.name).toBeTruthy();
      expect(rule.hosts.length).toBeGreaterThan(0);
      for (const host of rule.hosts) {
        expect(host).not.toContain("://");
        expect(host).not.toMatch(/\/$/);
        expect(host.startsWith("www.")).toBe(false);
      }

      expect(rule.unitsPerTask).toBeGreaterThan(0);
      expect(Number.isFinite(rule.unitsPerTask)).toBe(true);
      expect(["exact", "approx"]).toContain(rule.confidence);
      expect(rule.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(() => new URL(rule.sourceUrl)).not.toThrow();
      expect(rule.sourceUrl.startsWith("https://")).toBe(true);

      unitKeys.add(rule.unitKey);
    }

    expect(ids.size).toBe(CONTRIBUTION_RULES.length);
    expect([...unitKeys].every((key) => key.length > 0)).toBe(true);
  });

  it("matches every offline catalog project with a dedicated rule", () => {
    const hosts = Object.keys(catalog);
    expect(hosts.length).toBe(CONTRIBUTION_RULES.length);

    for (const host of hosts) {
      const rule = findContributionRule(`https://${host}/`);
      expect(rule.id, `catalog host ${host}`).not.toBe(
        CONTRIBUTION_DEFAULT_RULE.id,
      );
      expect(rule.hosts.some((alias) => normalizeHost(`https://${alias}/`) === host)).toBe(
        true,
      );
    }
  });

  it("has a translation for every rule's unit key", () => {
    const unitKeys = new Set(
      [...CONTRIBUTION_RULES, CONTRIBUTION_DEFAULT_RULE].map((r) => r.unitKey),
    );
    for (const key of unitKeys) {
      expect(
        (en as Record<string, unknown>).contribution,
        "en contribution section",
      ).toBeTruthy();
      const enUnits = (en.contribution as { units: Record<string, string> }).units;
      const zhUnits = (zhCN.contribution as { units: Record<string, string> }).units;
      expect(enUnits[key], `en unit ${key}`).toBeTruthy();
      expect(zhUnits[key], `zh_CN unit ${key}`).toBeTruthy();
    }
  });

  it("keeps all project-specific names distinct from the climate/WCG mixup", () => {
    const climate = findContributionRule("https://climateprediction.net/");
    expect(climate.id).toBe("climateprediction");
    expect(climate.name).toBe("Climateprediction.net");

    const wcg = findContributionRule("https://www.worldcommunitygrid.org/");
    expect(wcg.id).toBe("worldcommunitygrid");
    expect(wcg.name).toBe("World Community Grid");
  });
});

describe("normalizeHost / findContributionRule", () => {
  it("strips scheme, path, port, case and leading www", () => {
    expect(normalizeHost("https://WWW.Einstein.Phys.UWM.edu:443/run/")).toBe(
      "einstein.phys.uwm.edu",
    );
    expect(normalizeHost("http://worldcommunitygrid.org")).toBe(
      "worldcommunitygrid.org",
    );
  });

  it("matches common BOINC aliases and subdomains", () => {
    expect(
      findContributionRule("https://www.einsteinathome.org/").id,
    ).toBe("einsteinathome");
    expect(
      findContributionRule("https://einstein.phys.uwm.edu/").id,
    ).toBe("einsteinathome");
    expect(
      findContributionRule("https://boinc.bakerlab.org/rosetta/").id,
    ).toBe("rosettaathome");
    expect(
      findContributionRule("https://sub.milkyway.cs.rpi.edu/").id,
    ).toBe("milkywayathome");
  });

  it("does not match look-alike domains that merely end with the same text", () => {
    expect(
      findContributionRule("https://notworldcommunitygrid.org/").id,
    ).toBe(CONTRIBUTION_DEFAULT_RULE.id);
    expect(findContributionRule("https://fake-primegrid.com/").id).toBe(
      CONTRIBUTION_DEFAULT_RULE.id,
    );
  });

  it("falls back for empty, malformed or unknown URLs", () => {
    expect(findContributionRule("").id).toBe(CONTRIBUTION_DEFAULT_RULE.id);
    expect(findContributionRule("not a url").id).toBe(
      CONTRIBUTION_DEFAULT_RULE.id,
    );
    expect(findContributionRule("https://unknown.example/").id).toBe(
      CONTRIBUTION_DEFAULT_RULE.id,
    );
  });

  it("prefers the most specific alias when rules overlap", () => {
    const base: ContributionRule = {
      id: "base",
      name: "Base",
      hosts: ["example.org"],
      unitKey: "genericTask",
      unitsPerTask: 1,
      confidence: "exact",
      sourceUrl: "https://example.org/",
      verifiedAt: "2026-12-29",
    };
    const specific: ContributionRule = {
      ...base,
      id: "specific",
      name: "Specific",
      hosts: ["sub.example.org"],
    };
    expect(
      findContributionRule(
        "https://deep.sub.example.org/",
        [base, specific],
        CONTRIBUTION_DEFAULT_RULE,
      ).id,
    ).toBe("specific");
  });
});

describe("computeContributions", () => {
  it("converts completed tasks into project-specific units", () => {
    const rows = computeContributions([
      project({
        master_url: "https://einstein.phys.uwm.edu/",
        project_name: "Einstein@Home",
        user_total_credit: 87600.2,
        njobs_success: 967,
      }),
      project({
        master_url: "https://boinc.bakerlab.org/rosetta/",
        project_name: "Rosetta@home",
        user_total_credit: 125340.5,
        njobs_success: 1842,
      }),
    ]);

    const rosetta = rows.find((r) => r.ruleId === "rosettaathome")!;
    expect(rosetta.tasks).toBe(1842);
    expect(rosetta.amount).toBe(1842);
    expect(rosetta.unitKey).toBe("foldingTask");
    expect(rosetta.approx).toBe(false);
    expect(rosetta.fallback).toBe(false);

    const einstein = rows.find((r) => r.ruleId === "einsteinathome")!;
    expect(einstein.tasks).toBe(967);
    expect(einstein.amount).toBe(967);
    expect(einstein.unitKey).toBe("searchTask");
  });

  it("never derives a hidden multiplier from credit", () => {
    const [row] = computeContributions([
      project({
        master_url: "https://einstein.phys.uwm.edu/",
        user_total_credit: 999_999_999,
        njobs_success: 1,
      }),
    ]);
    expect(row.amount).toBe(1);
    expect(row.credit).toBe(999_999_999);
  });

  it("floors fractional tasks and ignores negative/NaN values", () => {
    const rows = computeContributions([
      project({ master_url: "https://einstein.phys.uwm.edu/", njobs_success: 12.9, user_total_credit: 50 }),
      project({ master_url: "https://boinc.bakerlab.org/rosetta/", njobs_success: -5, user_total_credit: 10 }),
      project({ master_url: "https://milkyway.cs.rpi.edu/milkyway/", njobs_success: Number.NaN, user_total_credit: 5 }),
    ]);
    expect(rows.map((r) => r.amount)).toEqual([12, 0, 0]);
  });

  it("skips projects with neither credit nor completed tasks", () => {
    const rows = computeContributions([
      project({ master_url: "https://einstein.phys.uwm.edu/", user_total_credit: 0, njobs_success: 0 }),
      project({ master_url: "https://boinc.bakerlab.org/rosetta/", user_total_credit: 0, njobs_success: 3 }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].ruleId).toBe("rosettaathome");
  });

  it("keeps credit-only projects visible with an em-dash-ready zero amount", () => {
    const [row] = computeContributions([
      project({ master_url: "https://worldcommunitygrid.org/", user_total_credit: 1234, njobs_success: 0 }),
    ]);
    expect(row.credit).toBe(1234);
    expect(row.tasks).toBe(0);
    expect(row.amount).toBe(0);
    expect(row.unitKey).toBe("researchTask");
  });

  it("uses the rule's canonical name instead of the mixed-up catalog name", () => {
    const [row] = computeContributions([
      project({
        master_url: "https://climateprediction.net/",
        project_name: "Climateprediction.net",
        njobs_success: 421,
        user_total_credit: 34200,
      }),
    ]);
    expect(row.projectName).toBe("Climateprediction.net");
    expect(row.ruleId).toBe("climateprediction");
  });

  it("uses the project's own name for an unknown host and marks it generic", () => {
    const [row] = computeContributions([
      project({
        master_url: "https://newproject.example/",
        project_name: "New Project",
        njobs_success: 55,
        user_total_credit: 100,
      }),
    ]);
    expect(row.projectName).toBe("New Project");
    expect(row.ruleId).toBe("generic");
    expect(row.fallback).toBe(true);
    expect(row.amount).toBe(55);
    expect(row.unitKey).toBe("genericTask");
    expect(row.sourceUrl).toBe(CONTRIBUTION_DEFAULT_RULE.sourceUrl);
  });

  it("falls back to the hostname when an unknown project has no name", () => {
    const [row] = computeContributions([
      project({
        master_url: "https://www.mystery.example/path/",
        project_name: "   ",
        njobs_success: 1,
        user_total_credit: 1,
      }),
    ]);
    expect(row.projectName).toBe("mystery.example");
  });

  it("supports approximate rules with a units-per-task multiplier", () => {
    const approxRule: ContributionRule = {
      id: "approx",
      name: "Approx Project",
      hosts: ["approx.example"],
      unitKey: "searchTask",
      unitsPerTask: 2.5,
      confidence: "approx",
      sourceUrl: "https://approx.example/",
      verifiedAt: "2026-12-29",
    };
    const [row] = computeContributions(
      [
        project({
          master_url: "https://approx.example/",
          njobs_success: 10,
          user_total_credit: 100,
        }),
      ],
      [approxRule],
      CONTRIBUTION_DEFAULT_RULE,
    );
    expect(row.amount).toBe(25);
    expect(row.unitsPerTask).toBe(2.5);
    expect(row.approx).toBe(true);
    expect(row.fallback).toBe(false);
  });

  it("sorts by credit descending, then tasks descending, then name", () => {
    const rows = computeContributions([
      project({
        master_url: "https://boinc.bakerlab.org/rosetta/",
        user_total_credit: 100,
        njobs_success: 2,
      }),
      project({
        master_url: "https://einstein.phys.uwm.edu/",
        user_total_credit: 100,
        njobs_success: 5,
      }),
      project({
        master_url: "https://milkyway.cs.rpi.edu/milkyway/",
        user_total_credit: 100,
        njobs_success: 5,
      }),
      project({
        master_url: "https://primegrid.com/",
        user_total_credit: 999,
        njobs_success: 1,
      }),
    ]);
    expect(rows.map((r) => r.ruleId)).toEqual([
      "primegrid",
      "einsteinathome",
      "milkywayathome",
      "rosettaathome",
    ]);
  });

  it("returns an empty list for no projects", () => {
    expect(computeContributions([])).toEqual([]);
  });
});

describe("contribution number formatting", () => {
  it("shows exact grouped integers", () => {
    expect(formatContributionExact(967, "en-US")).toBe("967");
    expect(formatContributionExact(1234567, "en-US")).toBe("1,234,567");
    expect(formatContributionExact(12.9, "en-US")).toBe("13");
  });

  it("stays exact for small counts and compacts large counts", () => {
    expect(formatContributionAmount(999, "en-US")).toBe("999");
    expect(formatContributionAmount(1842, "en-US")).toBe("1,842");
    expect(formatContributionAmount(12500, "en-US")).toBe("12.5K");
    expect(formatContributionAmount(12500, "zh-CN")).toBe("1.3万");
  });

  it("never returns negative or NaN output", () => {
    for (const bad of [-10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatContributionExact(bad, "en-US")).toBe("0");
      expect(formatContributionAmount(bad, "en-US")).toBe("0");
    }
  });

  it("falls back safely when a locale is invalid", () => {
    expect(formatContributionExact(1234, "not a locale")).toBe("1234");
    expect(formatContributionAmount(1234, "not a locale")).toBe("1234");
  });
});
