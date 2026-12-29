import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, RouterLinkStub } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import OverviewView from "./OverviewView.vue";
import { useProjectsStore } from "../stores/projects";
import { useConnectionStore } from "../stores/connection";
import { CONNECTION_STATE, type Project } from "../types/boinc";
import i18n from "../i18n";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

vi.mock("../composables/useRpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../composables/useRpc")>();
  return {
    ...actual,
    historyGetOverview: vi.fn().mockResolvedValue({
      host_key: "local",
      days: [],
      total_days: 0,
      total_gained: 0,
      avg_daily: 0,
      tasks_completed: 0,
      tasks_failed: 0,
      first_day: null,
      last_day: null,
    }),
  };
});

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

describe("OverviewView contribution card", () => {
  beforeEach(() => {
    i18n.global.locale.value = "en";
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function mountOverview(projects: Project[]) {
    setActivePinia(createPinia());
    const store = useProjectsStore();
    store.projects = projects;
    const connection = useConnectionStore();
    connection.state = CONNECTION_STATE.CONNECTED;
    const wrapper = mount(OverviewView, {
      global: { stubs: { RouterLink: RouterLinkStub } },
    });
    await flushPromises();
    return wrapper;
  }

  it("summarises the top three projects by credit and links to all contributions", async () => {
    const wrapper = await mountOverview([
      project({
        master_url: "https://boinc.bakerlab.org/rosetta/",
        project_name: "Rosetta@home",
        user_total_credit: 1000,
        njobs_success: 1200,
      }),
      project({
        master_url: "https://einstein.phys.uwm.edu/",
        project_name: "Einstein@Home",
        user_total_credit: 900,
        njobs_success: 967,
      }),
      project({
        master_url: "https://worldcommunitygrid.org/",
        project_name: "WCG",
        user_total_credit: 800,
        njobs_success: 421,
      }),
      project({
        master_url: "https://primegrid.com/",
        project_name: "PrimeGrid",
        user_total_credit: 700,
        njobs_success: 9999,
      }),
    ]);

    const card = wrapper.find(".contribution");
    expect(card.exists()).toBe(true);
    expect(card.find(".card-title").text()).toBe("My contribution");

    const rows = card.findAll(".contrib-row");
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain("Rosetta@home");
    expect(rows[0].text()).toContain("1,200");
    expect(rows[0].text()).toContain("protein folding tasks");
    expect(rows[1].text()).toContain("Einstein@Home");
    expect(rows[1].text()).toContain("search tasks");
    expect(rows[2].text()).toContain("World Community Grid");
    expect(rows[2].text()).toContain("research tasks");
    expect(card.text()).not.toContain("PrimeGrid");

    const link = wrapper.findComponent(RouterLinkStub);
    expect(link.props("to")).toBe("/contribution");
    expect(link.text()).toBe("View all");
  });

  it("hides the card when no project has contribution data", async () => {
    const wrapper = await mountOverview([
      project({
        master_url: "https://einstein.phys.uwm.edu/",
        user_total_credit: 0,
        njobs_success: 0,
      }),
    ]);

    expect(wrapper.find(".contribution").exists()).toBe(false);
  });
});
