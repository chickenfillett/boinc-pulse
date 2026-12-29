import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import ContributionView from "./ContributionView.vue";
import { useProjectsStore } from "../stores/projects";
import { useConnectionStore } from "../stores/connection";
import { CONNECTION_STATE, type Project } from "../types/boinc";
import i18n from "../i18n";
import { openUrl } from "@tauri-apps/plugin-opener";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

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

const rosetta = project({
  master_url: "https://boinc.bakerlab.org/rosetta/",
  project_name: "Rosetta@home",
  user_total_credit: 1000,
  njobs_success: 1000,
});
const einstein = project({
  master_url: "https://einstein.phys.uwm.edu/",
  project_name: "Einstein@Home",
  user_total_credit: 500,
  njobs_success: 967,
});
const unknown = project({
  master_url: "https://newproject.example/",
  project_name: "New Project",
  user_total_credit: 100,
  njobs_success: 55,
});

function mountView(
  projects: Project[],
  connectionState: (typeof CONNECTION_STATE)[keyof typeof CONNECTION_STATE] = CONNECTION_STATE.CONNECTED,
): VueWrapper {
  setActivePinia(createPinia());
  const projectsStore = useProjectsStore();
  projectsStore.projects = projects;
  const connection = useConnectionStore();
  connection.state = connectionState;
  return mount(ContributionView);
}

describe("ContributionView", () => {
  let wrapper: VueWrapper | null = null;

  beforeEach(() => {
    i18n.global.locale.value = "en";
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    vi.restoreAllMocks();
  });

  it("shows an empty state when no project has data", () => {
    wrapper = mountView([]);
    expect(wrapper.find(".empty-state").exists()).toBe(true);
    expect(wrapper.text()).toContain("No project contributions to convert yet");
  });

  it("hides the offline note while connected", () => {
    wrapper = mountView([rosetta], CONNECTION_STATE.CONNECTED);
    expect(wrapper.find(".offline-note").exists()).toBe(false);
  });

  it("shows the offline note when disconnected", () => {
    wrapper = mountView([rosetta], CONNECTION_STATE.DISCONNECTED);
    expect(wrapper.find(".offline-note").text()).toContain(
      "Not connected — showing the last synced data",
    );
  });

  it("renders project-specific units and sorted credit order", () => {
    wrapper = mountView([einstein, rosetta, unknown]);
    const cards = wrapper.findAll(".contribution-card");
    expect(cards).toHaveLength(3);

    expect(cards[0].find(".project-name").text()).toBe("Rosetta@home");
    expect(cards[0].find(".amount-value").text()).toBe("1,000");
    expect(cards[0].find(".amount-unit").text()).toBe("protein folding tasks");
    expect(cards[0].find(".credit-value").text()).toBe("1,000 BOINC");

    const einsteinCard = wrapper
      .findAll(".contribution-card")
      .find((c) => c.text().includes("Einstein@Home"))!;
    expect(einsteinCard.find(".amount-value").text()).toBe("967");
    expect(einsteinCard.find(".amount-unit").text()).toBe("search tasks");
    expect(einsteinCard.find(".rule-badge").exists()).toBe(false);

    const unknownCard = wrapper
      .findAll(".contribution-card")
      .find((c) => c.text().includes("New Project"))!;
    expect(unknownCard.find(".amount-value").text()).toBe("55");
    expect(unknownCard.find(".amount-unit").text()).toBe("computing tasks");
    expect(unknownCard.find(".rule-badge").text()).toBe("Generic");
  });

  it("expands and collapses the basis drawer", async () => {
    wrapper = mountView([rosetta]);
    expect(wrapper.find(".basis-panel").exists()).toBe(false);

    const toggle = wrapper.find(".basis-toggle");
    expect(toggle.text()).toBe("View basis");
    expect(toggle.attributes("aria-expanded")).toBe("false");

    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(toggle.text()).toBe("Hide basis");

    const panel = wrapper.find(".basis-panel");
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain("Completed tasks");
    expect(panel.text()).toContain("1,000");
    expect(panel.text()).toContain("BOINC credit");
    expect(panel.text()).toContain(
      "1,000 completed tasks × 1 = 1,000 protein folding tasks",
    );
    expect(panel.text()).toContain("boinc.bakerlab.org");
    expect(panel.text()).toContain("2026-12-29");

    await toggle.trigger("click");
    expect(wrapper.find(".basis-panel").exists()).toBe(false);
  });

  it("keeps only one basis drawer open at a time", async () => {
    wrapper = mountView([rosetta, einstein, unknown]);
    const toggles = wrapper.findAll(".basis-toggle");

    await toggles[0].trigger("click");
    expect(wrapper.findAll(".basis-panel")).toHaveLength(1);
    expect(wrapper.find(".basis-panel").text()).toContain(
      "protein folding tasks",
    );

    await toggles[1].trigger("click");
    expect(wrapper.findAll(".basis-panel")).toHaveLength(1);
    expect(wrapper.find(".basis-panel").text()).toContain("search tasks");
    expect(wrapper.find(".basis-panel").text()).not.toContain(
      "protein folding tasks",
    );
  });

  it("explains the generic fallback inside the drawer", async () => {
    wrapper = mountView([unknown]);
    await wrapper.find(".basis-toggle").trigger("click");
    expect(wrapper.find(".basis-panel").text()).toContain(
      "No project-specific rule; counted as completed tasks",
    );
  });

  it("shows a dash for a credit-only project with no completed tasks", () => {
    wrapper = mountView([
      project({
        master_url: "https://worldcommunitygrid.org/",
        user_total_credit: 500,
        njobs_success: 0,
      }),
    ]);
    expect(wrapper.find(".amount-value").text()).toBe("—");
    expect(wrapper.find(".amount-unit").text()).toBe("research tasks");
  });

  it("opens the source link through the system opener", async () => {
    vi.mocked(openUrl).mockClear();
    wrapper = mountView([rosetta]);
    await wrapper.find(".basis-toggle").trigger("click");
    await wrapper.find(".source-link").trigger("click");
    await flushPromises();
    expect(openUrl).toHaveBeenCalledWith("https://boinc.bakerlab.org/");
  });
});
