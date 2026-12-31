import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mount, flushPromises, VueWrapper } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import StatisticsView from "./StatisticsView.vue";
import { useProjectsStore } from "../stores/projects";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("../composables/useRpc", () => ({
  getStatistics: vi.fn().mockResolvedValue([
    {
      master_url: "https://example.com/",
      daily_statistics: [
        {
          day: 1700000000,
          user_total_credit: 100,
          user_expavg_credit: 10,
          host_total_credit: 50,
          host_expavg_credit: 5,
        },
        {
          day: 1700100000,
          user_total_credit: 200,
          user_expavg_credit: 20,
          host_total_credit: 100,
          host_expavg_credit: 10,
        },
      ],
    },
  ]),
  getProjectStatus: vi.fn().mockResolvedValue([]),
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
  historyGetProjects: vi.fn().mockResolvedValue([]),
  historyGetStats: vi.fn().mockResolvedValue({
    host_key: "local",
    db_path: "",
    db_size_bytes: 0,
    total_days: 0,
    sample_count: 0,
    task_count: 0,
    benchmark_count: 0,
  }),
}));

vi.mock("../components/PageHeader.vue", () => ({
  default: { template: '<div class="page-header"><slot /></div>' },
}));

vi.mock("../components/EmptyState.vue", () => ({
  default: { template: '<div class="empty-state"></div>' },
}));

vi.mock("../components/StatisticsChart.vue", () => ({
  default: {
    template: '<div class="statistics-chart">{{ title }}</div>',
    props: ["data", "title", "enabledSeries"],
  },
}));

function pressKey(key: string, target?: EventTarget) {
  const dispatchTarget = target ?? window;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  dispatchTarget.dispatchEvent(event);
}

describe("StatisticsView keyboard shortcuts", () => {
  let wrapper: VueWrapper;

  beforeEach(async () => {
    setActivePinia(createPinia());
    wrapper = mount(StatisticsView, {
      global: { stubs: { Teleport: true } },
    });
    await flushPromises();
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it("key 1 switches to single mode", async () => {
    // Start from a different mode
    await wrapper.find(".segment:nth-child(2)").trigger("click");
    expect(wrapper.find(".segment:nth-child(2)").classes()).toContain("active");
    pressKey("1");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".segment:nth-child(1)").classes()).toContain("active");
  });

  it("key 2 switches to all mode", async () => {
    pressKey("2");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".segment:nth-child(2)").classes()).toContain("active");
  });

  it("range buttons switch the active range", async () => {
    const rangeButtons = wrapper.findAll(".range-bar .segment");
    expect(rangeButtons).toHaveLength(3);
    // default is "30" (second button)
    expect(rangeButtons[1].classes()).toContain("active");
    await rangeButtons[0].trigger("click");
    expect(wrapper.find(".range-bar .segment:nth-child(1)").classes()).toContain(
      "active",
    );
  });

  it("shows project names (not raw URLs) in the project breakdown", async () => {
    const projectsStore = useProjectsStore();
    projectsStore.projects = [
      {
        master_url: "https://example.com/",
        project_name: "Example Project",
        user_total_credit: 1234,
        njobs_success: 5,
      } as never,
    ];
    await wrapper.vm.$nextTick();

    const detail = wrapper.find(".project-detail");
    expect(detail.exists()).toBe(true);
    expect(detail.text()).toContain("Example Project");
    expect(detail.text()).not.toContain("https://example.com/");
  });

  it("key u toggles user actor off then on", async () => {
    const userBtn = () => wrapper.findAll(".series-btn")[0];
    pressKey("u");
    await wrapper.vm.$nextTick();
    expect(userBtn().classes()).toContain("off");

    pressKey("u");
    await wrapper.vm.$nextTick();
    expect(userBtn().classes()).not.toContain("off");
  });

  it("key h toggles host actor off then on", async () => {
    const hostBtn = () => wrapper.findAll(".series-btn")[1];
    pressKey("h");
    await wrapper.vm.$nextTick();
    expect(hostBtn().classes()).toContain("off");

    pressKey("h");
    await wrapper.vm.$nextTick();
    expect(hostBtn().classes()).not.toContain("off");
  });

  it("does not toggle when only one actor remains", async () => {
    pressKey("h");
    await wrapper.vm.$nextTick();
    pressKey("u");
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".series-btn")[0].classes()).not.toContain("off");
  });

  it("ignores shortcuts when focus is on a select element", async () => {
    const select = document.createElement("select");
    wrapper.element.appendChild(select);

    pressKey("2", select);
    await wrapper.vm.$nextTick();
    // still in single mode
    expect(wrapper.find(".segment:nth-child(1)").classes()).toContain("active");

    pressKey("u", select);
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".series-btn")[0].classes()).not.toContain("off");

    pressKey("h", select);
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".series-btn")[1].classes()).not.toContain("off");
  });

  it("ignores shortcuts when focus is on an input element", async () => {
    const input = document.createElement("input");
    wrapper.element.appendChild(input);

    pressKey("3", input);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".segment:nth-child(1)").classes()).toContain("active");

    pressKey("u", input);
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".series-btn")[0].classes()).not.toContain("off");
  });
});
