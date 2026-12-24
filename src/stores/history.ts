import { defineStore } from "pinia";
import { ref } from "vue";
import {
  benchmarkHistory as rpcBenchmarkHistory,
  benchmarkRecord as rpcBenchmarkRecord,
  historyClear as rpcHistoryClear,
  historyExportCsv as rpcHistoryExportCsv,
  historyGetOverview,
  historyGetProjects,
  historyGetStats,
} from "../composables/useRpc";
import type {
  BenchmarkRecord,
  HistoryOverview,
  HistoryStats,
  ProjectHistory,
} from "../types/history";

/**
 * Read-only view over the local SQLite history. Recording happens in the
 * Rust background task; this store only loads what the UI asks for.
 */
export const useHistoryStore = defineStore("history", () => {
  const overview = ref<HistoryOverview | null>(null);
  const projects = ref<ProjectHistory[]>([]);
  const stats = ref<HistoryStats | null>(null);
  const benchmarks = ref<BenchmarkRecord[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const error = ref<string | null>(null);

  let inflight: Promise<void> | null = null;

  async function fetchAll(days = 0): Promise<void> {
    if (inflight) return inflight;
    loading.value = true;
    error.value = null;
    inflight = (async () => {
      try {
        const [ov, pr, st] = await Promise.all([
          historyGetOverview(days),
          historyGetProjects(days),
          historyGetStats(),
        ]);
        overview.value = ov ?? null;
        projects.value = Array.isArray(pr) ? pr : [];
        stats.value = st ?? null;
      } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
      } finally {
        loading.value = false;
        loaded.value = true;
        inflight = null;
      }
    })();
    return inflight;
  }

  async function fetchOverview(days = 30): Promise<void> {
    try {
      const ov = await historyGetOverview(days);
      if (ov) overview.value = ov;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function fetchStats(): Promise<void> {
    try {
      const st = await historyGetStats();
      if (st) stats.value = st;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function fetchBenchmarks(): Promise<void> {
    try {
      const rows = await rpcBenchmarkHistory();
      benchmarks.value = Array.isArray(rows) ? rows : [];
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function recordBenchmark(
    ncpus: number,
    fpops: number,
    iops: number,
    calculated: number,
  ): Promise<void> {
    try {
      const rows = await rpcBenchmarkRecord(ncpus, fpops, iops, calculated);
      if (Array.isArray(rows)) benchmarks.value = rows;
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function exportCsv(): Promise<string> {
    return rpcHistoryExportCsv();
  }

  async function clearLocal(): Promise<void> {
    await rpcHistoryClear();
    overview.value = null;
    projects.value = [];
    benchmarks.value = [];
    stats.value = null;
    loaded.value = false;
    await fetchAll(0);
  }

  return {
    overview,
    projects,
    stats,
    benchmarks,
    loading,
    loaded,
    error,
    fetchAll,
    fetchOverview,
    fetchStats,
    fetchBenchmarks,
    recordBenchmark,
    exportCsv,
    clearLocal,
  };
});
