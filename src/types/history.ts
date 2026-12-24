export interface DailySummaryPoint {
  day: string;
  total_credit_end: number;
  host_credit_end: number;
  credit_gained: number;
  user_expavg_credit: number;
  host_expavg_credit: number;
  tasks_completed: number;
  tasks_failed: number;
  disk_used_end: number;
  sample_count: number;
  coverage_seconds: number;
}

export interface HistoryOverview {
  host_key: string;
  days: DailySummaryPoint[];
  total_days: number;
  total_gained: number;
  avg_daily: number;
  tasks_completed: number;
  tasks_failed: number;
  first_day: string | null;
  last_day: string | null;
}

export interface ProjectDailyRow {
  day: string;
  project_url: string;
  project_name: string;
  credit_gained: number;
  total_credit_end: number;
  host_credit_end: number;
  user_expavg_credit: number;
  host_expavg_credit: number;
  tasks_completed: number;
  tasks_failed: number;
  disk_usage_end: number;
}

export interface ProjectHistory {
  project_url: string;
  project_name: string;
  daily: ProjectDailyRow[];
}

export interface HistoryStats {
  host_key: string;
  db_path: string;
  db_size_bytes: number;
  total_days: number;
  sample_count: number;
  task_count: number;
  benchmark_count: number;
}

export interface BenchmarkRecord {
  id: number;
  host_key: string;
  measured_at: number;
  recorded_at: number;
  p_ncpus: number;
  fpops_per_core: number;
  iops_per_core: number;
  fpops_total: number;
  iops_total: number;
}
