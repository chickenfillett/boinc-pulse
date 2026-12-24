<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  benchmarkHistory,
  benchmarkRecord,
  getHostInfo,
  runBenchmarks,
} from "../composables/useRpc";
import type { Coproc, HostInfo } from "../types/boinc";
import i18n from "../i18n";
import type { BenchmarkRecord } from "../types/history";
import PageHeader from "../components/PageHeader.vue";

const hostInfo = ref<HostInfo | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

function formatGB(bytes: number): string {
  if (bytes <= 0) return "0.0 GB";
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

function formatMB(bytes: number): string {
  if (bytes <= 0) return "0.0 MB";
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function formatGFLOPS(flops: number): string {
  if (flops <= 0) return "---";
  return `${(flops / 1e9).toFixed(2)} GFLOPS`;
}

function formatGIOPS(iops: number): string {
  if (iops <= 0) return "---";
  return `${(iops / 1e9).toFixed(2)} GIOPS`;
}

function formatCudaVersion(v: number): string {
  if (v <= 0) return "";
  const major = Math.floor(v / 1000);
  const minor = Math.floor((v % 1000) / 10);
  return minor > 0 ? `${major}.${minor}` : `${major}.0`;
}

/** Deduplicate CUDA + OpenCL entries for the same GPU. Prefer CUDA, merge OpenCL-only fields. */
const mergedGpus = computed(() => {
  if (!hostInfo.value) return [];
  const coprocs = hostInfo.value.coprocs;
  const cudaEntries = coprocs.filter((c) => c.coproc_type === "CUDA");
  const openclEntries = coprocs.filter((c) => c.coproc_type === "OpenCL");

  if (cudaEntries.length === 0) return openclEntries;

  return cudaEntries.map((cuda) => {
    // Find matching OpenCL entry by name similarity
    const ocl = openclEntries.find(
      (o) =>
        o.name === cuda.name ||
        cuda.name.includes(o.name) ||
        o.name.includes(cuda.name),
    );
    if (!ocl) return cuda;
    // Merge OpenCL-only fields into the CUDA entry
    const merged: Coproc = { ...cuda };
    if (!merged.vendor && ocl.vendor) merged.vendor = ocl.vendor;
    if (!merged.opencl_device_version && ocl.opencl_device_version)
      merged.opencl_device_version = ocl.opencl_device_version;
    if (!merged.opencl_driver_version && ocl.opencl_driver_version)
      merged.opencl_driver_version = ocl.opencl_driver_version;
    if (merged.available_ram <= 0 && ocl.available_ram > 0)
      merged.available_ram = ocl.available_ram;
    if (merged.peak_flops <= 0 && ocl.peak_flops > 0)
      merged.peak_flops = ocl.peak_flops;
    return merged;
  });
});

const budaRunner = computed(() => {
  if (!hostInfo.value) return null;
  return hostInfo.value.wsl_distros.find((d) => d.is_buda_runner) ?? null;
});

const wslExpanded = ref(false);

/* ── CPU benchmark ─────────────────────────────────────────────── */

const benchmarks = ref<BenchmarkRecord[]>([]);
const showBenchmarkConfirm = ref(false);
const benchmarkRunning = ref(false);
const benchmarkError = ref<string | null>(null);
let benchmarkTimer: ReturnType<typeof setInterval> | null = null;
let benchmarkStartedAt = 0;
let benchmarkBeforeCalculated = 0;
const BENCHMARK_TIMEOUT_MS = 180_000;

type DisplayBenchmark = Pick<
  BenchmarkRecord,
  | "measured_at"
  | "p_ncpus"
  | "fpops_per_core"
  | "iops_per_core"
  | "fpops_total"
  | "iops_total"
>;

const benchmarkTarget = computed<DisplayBenchmark | null>(() => {
  if (benchmarks.value.length > 0) return benchmarks.value[0];
  const info = hostInfo.value;
  if (info && info.p_calculated > 0 && info.p_fpops > 0) {
    const ncpus = info.p_ncpus > 0 ? info.p_ncpus : 1;
    return {
      measured_at: Math.round(info.p_calculated),
      p_ncpus: ncpus,
      fpops_per_core: info.p_fpops,
      iops_per_core: info.p_iops,
      fpops_total: info.p_fpops * ncpus,
      iops_total: info.p_iops * ncpus,
    };
  }
  return null;
});

const previousBenchmark = computed<DisplayBenchmark | null>(() =>
  benchmarks.value.length > 1 ? benchmarks.value[1] : null,
);

function percentChange(current: number, previous: number | undefined): number | null {
  if (!previous || previous <= 0 || !Number.isFinite(current)) return null;
  return ((current - previous) / previous) * 100;
}

const fpDelta = computed(() =>
  benchmarkTarget.value && previousBenchmark.value
    ? percentChange(
        benchmarkTarget.value.fpops_per_core,
        previousBenchmark.value.fpops_per_core,
      )
    : null,
);

const iopDelta = computed(() =>
  benchmarkTarget.value && previousBenchmark.value
    ? percentChange(
        benchmarkTarget.value.iops_per_core,
        previousBenchmark.value.iops_per_core,
      )
    : null,
);

function formatDelta(delta: number | null): string {
  if (delta == null) return "";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}%`;
}

const WORLD_POPULATION = 8.2e9;

/** Turn raw ops/sec into a quantity people can picture. */
function worldComparison(ops: number, kind: "fp" | "int"): string {
  if (!Number.isFinite(ops) || ops <= 0) return "";
  const ratio = ops / WORLD_POPULATION;
  if (ratio < 1) {
    return i18n.global.t(`host.benchmark.world.${kind}Percent`, {
      n: Math.max(1, Math.round(ratio * 100)),
    });
  }
  return i18n.global.t(`host.benchmark.world.${kind}Multiple`, {
    n: ratio.toFixed(1),
  });
}

const fpWorldComparison = computed(() =>
  benchmarkTarget.value
    ? worldComparison(benchmarkTarget.value.fpops_per_core, "fp")
    : "",
);

const intWorldComparison = computed(() =>
  benchmarkTarget.value
    ? worldComparison(benchmarkTarget.value.iops_per_core, "int")
    : "",
);

const totalWorldComparison = computed(() =>
  benchmarkTarget.value
    ? worldComparison(benchmarkTarget.value.fpops_total, "fp")
    : "",
);

function formatBenchmarkTime(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "---";
  try {
    const current = String(
      (i18n.global.locale as unknown as { value?: string }).value ?? "en",
    ).replace("_", "-");
    return new Intl.DateTimeFormat(current, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(unixSeconds * 1000));
  } catch {
    return new Date(unixSeconds * 1000).toLocaleString();
  }
}

function stopBenchmarkTimer() {
  if (benchmarkTimer !== null) {
    clearInterval(benchmarkTimer);
    benchmarkTimer = null;
  }
}

async function storeCurrentBenchmark(info: HostInfo): Promise<void> {
  if (info.p_calculated > 0 && info.p_fpops > 0) {
    benchmarks.value = await benchmarkRecord(
      info.p_ncpus,
      info.p_fpops,
      info.p_iops,
      info.p_calculated,
    );
  } else {
    benchmarks.value = await benchmarkHistory();
  }
}

async function pollBenchmark(): Promise<void> {
  if (!benchmarkRunning.value) return;
  if (Date.now() - benchmarkStartedAt > BENCHMARK_TIMEOUT_MS) {
    stopBenchmarkTimer();
    benchmarkRunning.value = false;
    benchmarkError.value = "benchmark_timeout";
    return;
  }
  try {
    const info = await getHostInfo();
    if (
      info.p_calculated > 0 &&
      info.p_calculated !== benchmarkBeforeCalculated
    ) {
      stopBenchmarkTimer();
      hostInfo.value = info;
      await storeCurrentBenchmark(info);
      benchmarkRunning.value = false;
    }
  } catch {
    // Transient RPC errors while BOINC is busy are retried until timeout.
  }
}

async function startBenchmark(): Promise<void> {
  showBenchmarkConfirm.value = false;
  benchmarkError.value = null;
  benchmarkRunning.value = true;
  benchmarkBeforeCalculated = hostInfo.value?.p_calculated ?? 0;
  benchmarkStartedAt = Date.now();
  try {
    await runBenchmarks();
    await pollBenchmark();
    if (benchmarkRunning.value) {
      stopBenchmarkTimer();
      benchmarkTimer = setInterval(() => void pollBenchmark(), 2000);
    }
  } catch (e) {
    benchmarkRunning.value = false;
    benchmarkError.value = String(e);
  }
}

onMounted(async () => {
  loading.value = true;
  error.value = null;
  try {
    const info = await getHostInfo();
    hostInfo.value = info;
    try {
      await storeCurrentBenchmark(info);
    } catch {
      // History may be unavailable; host info still renders normally.
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    loading.value = false;
  }
});

onUnmounted(() => {
  stopBenchmarkTimer();
});
</script>

<template>
  <div class="host-info-view">
    <PageHeader />

    <p v-if="error" class="error-text">{{ error }}</p>

    <div v-if="loading" class="loading-text">
      {{ $t("host.loading") }}
    </div>

    <template v-else-if="hostInfo">
      <div class="cards-grid">
        <!-- CPU benchmark: a deliberately low-frequency diagnostic. -->
        <div class="info-card benchmark-card">
          <div class="benchmark-head">
            <div>
              <h3 class="card-title benchmark-title">
                {{ $t("host.benchmark.title") }}
              </h3>
            </div>
            <button
              class="benchmark-btn"
              :disabled="benchmarkRunning"
              @click="showBenchmarkConfirm = true"
            >
              {{
                benchmarkRunning
                  ? $t("host.benchmark.running")
                  : $t("host.benchmark.run")
              }}
            </button>
          </div>

          <div v-if="showBenchmarkConfirm" class="benchmark-confirm">
            <p>{{ $t("host.benchmark.confirm") }}</p>
            <div class="benchmark-confirm-actions">
              <button
                class="benchmark-btn secondary"
                @click="showBenchmarkConfirm = false"
              >
                {{ $t("confirm.cancel") }}
              </button>
              <button class="benchmark-btn" @click="startBenchmark">
                {{ $t("host.benchmark.start") }}
              </button>
            </div>
          </div>

          <p v-if="benchmarkError" class="benchmark-error">
            {{
              benchmarkError === "benchmark_timeout"
                ? $t("host.benchmark.timeout")
                : benchmarkError
            }}
          </p>

          <template v-if="benchmarkTarget">
            <div class="benchmark-grid">
              <div class="benchmark-stat">
                <span>{{ $t("host.benchmark.lastTested") }}</span>
                <strong>{{ formatBenchmarkTime(benchmarkTarget.measured_at) }}</strong>
              </div>
              <div class="benchmark-stat">
                <span>{{ $t("host.benchmark.fpPerCore") }}</span>
                <strong>
                  {{ formatGFLOPS(benchmarkTarget.fpops_per_core) }}
                  <em
                    v-if="fpDelta != null"
                    class="benchmark-delta"
                    :class="{ down: fpDelta < 0 }"
                    >{{ formatDelta(fpDelta) }}</em
                  >
                </strong>
                <small class="benchmark-analogy">{{ fpWorldComparison }}</small>
              </div>
              <div class="benchmark-stat">
                <span>{{ $t("host.benchmark.intPerCore") }}</span>
                <strong>
                  {{ formatGIOPS(benchmarkTarget.iops_per_core) }}
                  <em
                    v-if="iopDelta != null"
                    class="benchmark-delta"
                    :class="{ down: iopDelta < 0 }"
                    >{{ formatDelta(iopDelta) }}</em
                  >
                </strong>
                <small class="benchmark-analogy">{{ intWorldComparison }}</small>
              </div>
              <div class="benchmark-stat">
                <span>{{ $t("host.benchmark.cores") }}</span>
                <strong>{{ benchmarkTarget.p_ncpus }}</strong>
              </div>
              <div class="benchmark-stat">
                <span>{{ $t("host.benchmark.totalFp") }}</span>
                <strong>{{ formatGFLOPS(benchmarkTarget.fpops_total) }}</strong>
                <small class="benchmark-analogy">{{ totalWorldComparison }}</small>
              </div>
            </div>
          </template>
          <p v-else class="benchmark-empty">
            {{ $t("host.benchmark.noResults") }}
          </p>

          <div v-if="benchmarks.length > 1" class="benchmark-history">
            <span class="benchmark-history-title">{{
              $t("host.benchmark.history")
            }}</span>
            <ul>
              <li v-for="row in benchmarks.slice(0, 5)" :key="row.id">
                <span>{{ formatBenchmarkTime(row.measured_at) }}</span>
                <span>
                  {{ formatGFLOPS(row.fpops_per_core) }} ·
                  {{ formatGIOPS(row.iops_per_core) }} ·
                  {{ $t("host.benchmark.coresShort", { n: row.p_ncpus }) }}
                </span>
              </li>
            </ul>
          </div>
        </div>

        <!-- System -->
        <div class="info-card">
          <h3 class="card-title">{{ $t("host.system") }}</h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.hostname") }}</span>
              <span class="info-value">{{
                hostInfo.domain_name || "---"
              }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.ipAddress") }}</span>
              <span class="info-value">{{ hostInfo.ip_addr || "---" }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.operatingSystem") }}</span>
              <span class="info-value">{{ hostInfo.os_name || "---" }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.osVersion") }}</span>
              <span class="info-value">{{ hostInfo.os_version || "---" }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.product") }}</span>
              <span class="info-value">{{
                hostInfo.product_name || "---"
              }}</span>
            </div>
          </div>
        </div>

        <!-- Processor -->
        <div class="info-card">
          <h3 class="card-title">{{ $t("host.processor") }}</h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.cpuCores") }}</span>
              <span class="info-value">{{ hostInfo.p_ncpus }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.vendor") }}</span>
              <span class="info-value">{{ hostInfo.p_vendor || "---" }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.model") }}</span>
              <span class="info-value">{{ hostInfo.p_model || "---" }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.floatingPoint") }}</span>
              <span class="info-value">{{
                formatGFLOPS(hostInfo.p_fpops)
              }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.integerOps") }}</span>
              <span class="info-value">{{ formatGIOPS(hostInfo.p_iops) }}</span>
            </div>
          </div>
        </div>

        <!-- GPU (one card per merged GPU) -->
        <div v-for="(gpu, i) in mergedGpus" :key="i" class="info-card">
          <h3 class="card-title">
            {{ $t("host.gpu") }}{{ mergedGpus.length > 1 ? ` ${i + 1}` : "" }}
          </h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.gpuName") }}</span>
              <span class="info-value">{{ gpu.name || "---" }}</span>
            </div>
            <div v-if="gpu.vendor" class="info-row">
              <span class="info-label">{{ $t("host.gpuVendor") }}</span>
              <span class="info-value">{{ gpu.vendor }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.vram") }}</span>
              <span class="info-value">{{ formatGB(gpu.available_ram) }}</span>
            </div>
            <div v-if="gpu.driver_version" class="info-row">
              <span class="info-label">{{ $t("host.driverVersion") }}</span>
              <span class="info-value">{{ gpu.driver_version }}</span>
            </div>
            <div v-if="gpu.cuda_version > 0" class="info-row">
              <span class="info-label">{{ $t("host.cudaVersion") }}</span>
              <span class="info-value">{{
                formatCudaVersion(gpu.cuda_version)
              }}</span>
            </div>
            <div v-if="gpu.compute_cap_major > 0" class="info-row">
              <span class="info-label">{{ $t("host.computeCapability") }}</span>
              <span class="info-value"
                >{{ gpu.compute_cap_major }}.{{ gpu.compute_cap_minor }}</span
              >
            </div>
            <div v-if="gpu.opencl_device_version" class="info-row">
              <span class="info-label">{{ $t("host.openclVersion") }}</span>
              <span class="info-value">{{ gpu.opencl_device_version }}</span>
            </div>
          </div>
        </div>

        <!-- Memory -->
        <div class="info-card">
          <h3 class="card-title">{{ $t("host.memory") }}</h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.physicalMemory") }}</span>
              <span class="info-value">{{ formatGB(hostInfo.m_nbytes) }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.cache") }}</span>
              <span class="info-value">{{ formatMB(hostInfo.m_cache) }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.swapSpace") }}</span>
              <span class="info-value">{{ formatGB(hostInfo.m_swap) }}</span>
            </div>
          </div>
        </div>

        <!-- Disk -->
        <div class="info-card">
          <h3 class="card-title">{{ $t("host.disk") }}</h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.totalDisk") }}</span>
              <span class="info-value">{{ formatGB(hostInfo.d_total) }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.freeDisk") }}</span>
              <span class="info-value">{{ formatGB(hostInfo.d_free) }}</span>
            </div>
          </div>
        </div>

        <!-- Virtualization -->
        <div class="info-card">
          <h3 class="card-title">{{ $t("host.virtualization") }}</h3>
          <div class="info-rows">
            <div class="info-row">
              <span class="info-label">{{ $t("host.virtualbox") }}</span>
              <span class="info-value">
                {{ hostInfo.virtualbox_version || $t("host.notInstalled") }}
              </span>
            </div>
            <div class="info-row">
              <span class="info-label">{{ $t("host.vmExtensions") }}</span>
              <span class="info-value">
                {{
                  hostInfo.p_vm_extensions_disabled
                    ? $t("host.vmDisabled")
                    : $t("host.vmEnabled")
                }}
              </span>
            </div>
            <div
              class="info-row wsl-header"
              :class="{ clickable: !!budaRunner }"
              @click="budaRunner && (wslExpanded = !wslExpanded)"
            >
              <span class="info-label">
                <span v-if="budaRunner" class="expand-icon">{{
                  wslExpanded ? "\u25BE" : "\u25B8"
                }}</span>
                {{ $t("host.wslBuda") }}
              </span>
              <span v-if="budaRunner" class="info-value">{{
                $t("host.installed")
              }}</span>
              <a
                v-else
                class="install-btn"
                href="https://github.com/BOINC/boinc/wiki/Installing-Docker-on-Windows"
                target="_blank"
                rel="noopener"
                @click.stop
                >{{ $t("host.install") }}</a
              >
            </div>
            <template v-if="budaRunner && wslExpanded">
              <div class="info-row sub-row">
                <span class="info-label">{{ $t("host.distro") }}</span>
                <span class="info-value">{{ budaRunner.distro_name }}</span>
              </div>
              <div v-if="budaRunner.os_version" class="info-row sub-row">
                <span class="info-label">{{ $t("host.os") }}</span>
                <span class="info-value">{{ budaRunner.os_version }}</span>
              </div>
              <div class="info-row sub-row">
                <span class="info-label">{{ $t("host.docker") }}</span>
                <span class="info-value">{{
                  budaRunner.docker_version || $t("host.notInstalled")
                }}</span>
              </div>
            </template>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.host-info-view {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: auto;
  padding: 0 var(--space-lg) var(--space-lg);
}

.error-text {
  color: var(--color-danger);
  font-size: var(--font-size-md);
  margin-bottom: var(--space-md);
}

.loading-text {
  color: var(--color-text-secondary);
  font-size: var(--font-size-md);
  padding: var(--space-xl) 0;
}

.cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr));
  gap: var(--space-lg);
}

.info-card {
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  padding: var(--space-lg);
  box-shadow: var(--shadow-sm);
  transition: box-shadow var(--transition-normal);
}

.info-card:hover {
  box-shadow: var(--shadow-md);
}

.card-title {
  margin: 0 0 var(--space-md) 0;
  font-size: var(--font-size-lg);
  font-weight: 600;
  color: var(--color-text-primary);
  padding-bottom: var(--space-sm);
  border-bottom: 1px solid var(--color-border-light);
}

.info-rows {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-sm) 0;
  border-bottom: 1px solid var(--color-border-light);
}

.info-row:last-child {
  border-bottom: none;
}

.info-row.sub-row {
  padding-left: var(--space-lg);
}

.wsl-header.clickable {
  cursor: pointer;
  user-select: none;
}

.wsl-header.clickable:hover {
  background: var(--color-bg-hover, rgba(0, 0, 0, 0.03));
}

.expand-icon {
  display: inline-block;
  width: 1em;
  font-size: var(--font-size-sm);
}

.install-btn {
  display: inline-block;
  padding: var(--space-xs) var(--space-md);
  font-size: var(--font-size-sm);
  font-weight: 500;
  color: var(--color-accent);
  border: 1px solid var(--color-accent);
  border-radius: var(--radius-md, 6px);
  text-decoration: none;
  cursor: pointer;
  transition:
    background var(--transition-normal),
    color var(--transition-normal);
}

.install-btn:hover {
  background: var(--color-accent);
  color: #fff;
}

.info-label {
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
  font-weight: 400;
}

.info-value {
  font-size: var(--font-size-md);
  color: var(--color-text-primary);
  font-weight: 500;
  text-align: right;
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── CPU benchmark card ────────────────────────────────────────── */

.benchmark-card {
  grid-column: 1 / -1;
}

.benchmark-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.benchmark-title {
  margin-bottom: 4px;
  padding-bottom: 0;
  border-bottom: none;
}

.benchmark-btn {
  flex-shrink: 0;
  padding: 8px 14px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.12);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-weight: 600;
  cursor: pointer;
  transition: background var(--transition-fast), opacity var(--transition-fast);
}

.benchmark-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.2);
}

.benchmark-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.benchmark-btn.secondary {
  background: transparent;
}

.benchmark-confirm {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--color-border-light);
}

.benchmark-confirm p {
  margin: 0 0 10px;
  font-size: var(--font-size-sm);
  line-height: 1.55;
  color: var(--color-text-secondary);
}

.benchmark-confirm-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.benchmark-error {
  margin: 12px 0 0;
  font-size: var(--font-size-sm);
  line-height: 1.5;
  color: var(--color-danger);
}

.benchmark-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-top: 16px;
}

.benchmark-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid var(--color-border-light);
}

.benchmark-stat span {
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}

.benchmark-stat strong {
  font-size: var(--font-size-md);
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.benchmark-delta {
  margin-left: 4px;
  font-style: normal;
  font-size: var(--font-size-xs);
  color: var(--color-success, #7ee2a8);
}

.benchmark-delta.down {
  color: var(--color-danger);
}

.benchmark-analogy {
  font-size: var(--font-size-xs);
  line-height: 1.4;
  color: var(--color-text-secondary);
}

.benchmark-empty {
  margin: 14px 0 0;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.benchmark-history {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--color-border-light);
}

.benchmark-history-title {
  display: block;
  margin-bottom: 6px;
  font-size: var(--font-size-xs);
  font-weight: 600;
  color: var(--color-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.benchmark-history ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.benchmark-history li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

</style>
