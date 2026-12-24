import type {
  BenchmarkRecord,
  DailySummaryPoint,
  HistoryOverview,
  HistoryStats,
  ProjectDailyRow,
  ProjectHistory,
} from "../../types/history";
import { mockProjects } from "./projects";
import { mockHostInfo } from "./hostInfo";

function localDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const baseDay = new Date();
baseDay.setHours(0, 0, 0, 0);

const shares = [0.42, 0.33, 0.25];
const projects: ProjectHistory[] = mockProjects.slice(0, 3).map((p) => ({
  project_url: p.master_url,
  project_name: p.project_name,
  daily: [],
}));

let projectTotal = [128_000, 74_000, 41_000];
let hostTotal = [62_000, 36_000, 19_000];
const days: DailySummaryPoint[] = [];

for (let i = 13; i >= 0; i--) {
  const d = new Date(baseDay);
  d.setDate(d.getDate() - i);
  const day = localDay(d);
  const dayGain = 900 + ((i * 173) % 620);
  let dayTotal = 0;
  let dayHost = 0;

  projects.forEach((proj, idx) => {
    const gain = Math.round(dayGain * shares[idx]);
    projectTotal[idx] += gain;
    hostTotal[idx] += Math.round(gain * 0.48);
    dayTotal += projectTotal[idx];
    dayHost += hostTotal[idx];
    const row: ProjectDailyRow = {
      day,
      project_url: proj.project_url,
      project_name: proj.project_name,
      credit_gained: gain,
      total_credit_end: projectTotal[idx],
      host_credit_end: hostTotal[idx],
      user_expavg_credit: Math.round(dayGain * shares[idx] * 0.85),
      host_expavg_credit: Math.round(dayGain * shares[idx] * 0.42),
      tasks_completed: (i + idx) % 3 === 0 ? 2 : 1,
      tasks_failed: 0,
      disk_usage_end: 1_500_000_000 + idx * 240_000_000,
    };
    proj.daily.push(row);
  });

  days.push({
    day,
    total_credit_end: dayTotal,
    host_credit_end: dayHost,
    credit_gained: dayGain,
    user_expavg_credit: Math.round(dayGain * 0.85),
    host_expavg_credit: Math.round(dayGain * 0.42),
    tasks_completed: 4 + (i % 3),
    tasks_failed: i === 6 ? 1 : 0,
    disk_used_end: 1_980_000_000,
    sample_count: 288,
    coverage_seconds: 86_400,
  });
}

const totalGained = days.reduce((sum, d) => sum + d.credit_gained, 0);
const totalCompleted = days.reduce((sum, d) => sum + d.tasks_completed, 0);
const totalFailed = days.reduce((sum, d) => sum + d.tasks_failed, 0);

export const mockHistoryState = {
  days,
  projects,
  stats: {
    host_key: "local",
    db_path: "~/Library/Application Support/com.boincpulse.desktop/history.db",
    db_size_bytes: 184_320,
    total_days: days.length,
    sample_count: 4032,
    task_count: 86,
    benchmark_count: 2,
  } as HistoryStats,
  benchmarks: [
    {
      id: 1,
      host_key: "local",
      measured_at: Math.round(Date.now() / 1000) - 7 * 86400,
      recorded_at: Math.round(Date.now() / 1000) - 7 * 86400,
      p_ncpus: 8,
      fpops_per_core: 3_105_000_000,
      iops_per_core: 6_229_000_000,
      fpops_total: 24_840_000_000,
      iops_total: 49_832_000_000,
    },
    {
      id: 2,
      host_key: "local",
      measured_at: Math.round(mockHostInfo.p_calculated),
      recorded_at: Math.round(Date.now() / 1000) - 3600,
      p_ncpus: 8,
      fpops_per_core: mockHostInfo.p_fpops,
      iops_per_core: mockHostInfo.p_iops,
      fpops_total: mockHostInfo.p_fpops * 8,
      iops_total: mockHostInfo.p_iops * 8,
    },
  ] as BenchmarkRecord[],
};

export function mockOverview(daysLimit: number): HistoryOverview {
  const selected =
    daysLimit > 0 ? mockHistoryState.days.slice(-daysLimit) : mockHistoryState.days;
  const all = mockHistoryState.days;
  return {
    host_key: "local",
    days: selected,
    total_days: all.length,
    total_gained: totalGained,
    avg_daily: all.length > 0 ? totalGained / all.length : 0,
    tasks_completed: totalCompleted,
    tasks_failed: totalFailed,
    first_day: all[0]?.day ?? null,
    last_day: all[all.length - 1]?.day ?? null,
  };
}

export function mockProjectsHistory(daysLimit: number): ProjectHistory[] {
  if (daysLimit <= 0) return mockHistoryState.projects;
  const first = mockHistoryState.days.slice(-daysLimit)[0]?.day;
  if (!first) return [];
  return mockHistoryState.projects.map((p) => ({
    ...p,
    daily: p.daily.filter((d) => d.day >= first),
  }));
}
