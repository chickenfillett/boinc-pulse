<script setup lang="ts">
/**
 * Overview — the "glass cockpit" of BOINC Pulse.
 *
 * One screen answers: is it working, what is it doing, and is my machine fine?
 * Layout: a 12-column frosted-glass grid (hero task → compute rings → machine
 * health → four metric cards → project share → 30-day trend → recent notices).
 * Every number comes straight from BOINC client_state / daily statistics —
 * nothing is estimated.
 */
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  ArrowUpRight,
  Bell,
  CircleAlert,
  Cpu,
  HardDrive,
  MemoryStick,
  Monitor,
  Pause,
  Play,
  Server,
} from "lucide-vue-next";
import { useTasksStore } from "../stores/tasks";
import { useProjectsStore } from "../stores/projects";
import { useClientStore } from "../stores/client";
import { useConnectionStore } from "../stores/connection";
import { useStatisticsStore } from "../stores/statistics";
import { useNoticesStore } from "../stores/notices";
import { getHostInfo } from "../composables/useRpc";
import { getSuspendReasonText } from "../composables/useSuspendReasons";
import type { HostInfo, Notice, TaskResult } from "../types/boinc";
import { ACTIVE_TASK_STATE, CONNECTION_STATE, RUN_MODE } from "../types/boinc";
import {
  formatBytes,
  formatCreditParts,
  formatDurationShort,
  formatEta,
  formatPercent,
  formatRelativeTime,
} from "../utils/format";
import { lookupProjectCard, projectHomeLink } from "../utils/projectInfo";
import { colorForIndex } from "../constants/chartColors";

const { t } = useI18n();
const router = useRouter();

const tasksStore = useTasksStore();
const projectsStore = useProjectsStore();
const clientStore = useClientStore();
const connection = useConnectionStore();
const statisticsStore = useStatisticsStore();
const noticesStore = useNoticesStore();

const hostInfo = ref<HostInfo | null>(null);
let hostTimer: ReturnType<typeof setInterval> | null = null;

async function loadHost() {
  try {
    hostInfo.value = await getHostInfo();
  } catch {
    // Host info is cosmetic; a failure must not blank the dashboard.
  }
}

onMounted(() => {
  loadHost();
  hostTimer = setInterval(loadHost, 60_000);
});

onUnmounted(() => {
  if (hostTimer !== null) clearInterval(hostTimer);
});

/* ════════════════════════════════════════════════════════════════
   Run state
   ════════════════════════════════════════════════════════════════ */

const isPaused = computed(() => clientStore.status.task_mode === RUN_MODE.NEVER);
const suspendReason = computed(
  () =>
    getSuspendReasonText(clientStore.status.task_suspend_reason) ||
    getSuspendReasonText(clientStore.status.gpu_suspend_reason),
);
const isSuspended = computed(() => suspendReason.value !== "");

const loadedTasks = computed(() =>
  tasksStore.tasks.filter((task) => task.active_task),
);
const executingTasks = computed(() => loadedTasks.value.filter(isExecuting));

const runStateLabel = computed(() => {
  if (isPaused.value) return t("overview.state.paused");
  if (isSuspended.value) return t("overview.state.suspended");
  if (loadedTasks.value.length === 0) return t("overview.state.idle");
  if (executingTasks.value.length === 0) return t("overview.state.allSuspended");
  return t("overview.state.running");
});

const runTone = computed<"ok" | "warn" | "idle">(() => {
  if (isPaused.value) return "idle";
  if (isSuspended.value || executingTasks.value.length === 0) return "warn";
  return "ok";
});

async function togglePause() {
  await clientStore.setRunMode(isPaused.value ? RUN_MODE.AUTO : RUN_MODE.NEVER);
}

/* ════════════════════════════════════════════════════════════════
   Tasks
   ════════════════════════════════════════════════════════════════ */

const projectNameByUrl = computed(() => {
  const map = new Map<string, string>();
  for (const p of projectsStore.projects) {
    map.set(p.master_url, p.project_name);
  }
  return map;
});

function nameFor(task: TaskResult): string {
  return (
    lookupProjectCard(task.project_url)?.name ??
    projectNameByUrl.value.get(task.project_url) ??
    t("overview.unknownProject")
  );
}

function isExecuting(task: TaskResult): boolean {
  return (
    !!task.active_task &&
    task.active_task_state === ACTIVE_TASK_STATE.EXECUTING &&
    !task.suspended_via_gui &&
    !task.project_suspended_via_gui
  );
}

/** Executing tasks when there are any, otherwise the paused ones for context. */
const runningTasks = computed(() =>
  executingTasks.value.length > 0 ? executingTasks.value : loadedTasks.value,
);

const primaryTask = computed(() => runningTasks.value[0] ?? null);
const secondaryTasks = computed(() => runningTasks.value.slice(1, 3));
const hiddenTaskCount = computed(() =>
  Math.max(0, runningTasks.value.length - 3),
);

function isGpuTask(task: TaskResult): boolean {
  return /GPU/i.test(task.resources ?? "");
}

function progressOf(task: TaskResult): number {
  return Math.min(1, Math.max(0, task.fraction_done ?? 0));
}

/* ════════════════════════════════════════════════════════════════
   Credits & job counts
   ════════════════════════════════════════════════════════════════ */

const totalCredit = computed(() =>
  projectsStore.projects.reduce((sum, p) => sum + (p.user_total_credit ?? 0), 0),
);
const hostCredit = computed(() =>
  projectsStore.projects.reduce((sum, p) => sum + (p.host_total_credit ?? 0), 0),
);
const dailyCredit = computed(() =>
  projectsStore.projects.reduce(
    (sum, p) => sum + (p.user_expavg_credit ?? 0),
    0,
  ),
);

const jobCounts = computed(() => {
  let ok = 0;
  let err = 0;
  for (const p of projectsStore.projects) {
    ok += p.njobs_success ?? 0;
    err += p.njobs_error ?? 0;
  }
  return { ok, err };
});

const successRate = computed(() => {
  const { ok, err } = jobCounts.value;
  const total = ok + err;
  return total > 0 ? ok / total : null;
});

const slotRatio = computed(() =>
  loadedTasks.value.length > 0
    ? executingTasks.value.length / loadedTasks.value.length
    : 0,
);

/* ════════════════════════════════════════════════════════════════
   Daily statistics series (aggregated across projects)
   ════════════════════════════════════════════════════════════════ */

interface DayPoint {
  day: number;
  user: number;
  host: number;
  expavg: number;
}

const creditSeries = computed<DayPoint[]>(() => {
  const map = new Map<number, DayPoint>();
  for (const ps of statisticsStore.projectStats) {
    for (const d of ps.daily_statistics ?? []) {
      if (!Number.isFinite(d.day)) continue;
      const key = Math.round(d.day / 86400) * 86400;
      const cur = map.get(key) ?? { day: key, user: 0, host: 0, expavg: 0 };
      cur.user += d.user_total_credit ?? 0;
      cur.host += d.host_total_credit ?? 0;
      cur.expavg += d.user_expavg_credit ?? 0;
      map.set(key, cur);
    }
  }
  return [...map.values()].sort((a, b) => a.day - b.day);
});

const userSeries = computed(() => creditSeries.value.map((p) => p.user));
const hostSeries = computed(() => creditSeries.value.map((p) => p.host));
const expavgSeries = computed(() => creditSeries.value.map((p) => p.expavg));

/** Polyline path for a tiny decorative sparkline. */
function sparkPath(values: number[], w = 120, h = 30, pad = 3): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  return values
    .map((v, i) => {
      const x = pad + (i / (values.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

/* ════════════════════════════════════════════════════════════════
   30-day trend chart (cumulative total credit)
   ════════════════════════════════════════════════════════════════ */

const TREND_W = 640;
const TREND_H = 150;
const TREND_PAD_X = 10;
const TREND_PAD_Y = 14;

const trendValues = computed(() => userSeries.value.slice(-30));

const trendPoints = computed(() => {
  const vals = trendValues.value;
  if (vals.length < 2) return [] as Array<{ x: number; y: number }>;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  return vals.map((v, i) => ({
    x:
      TREND_PAD_X +
      (i / (vals.length - 1)) * (TREND_W - TREND_PAD_X * 2),
    y: TREND_H - TREND_PAD_Y - ((v - min) / span) * (TREND_H - TREND_PAD_Y * 2),
  }));
});

/** Catmull-Rom → cubic Bézier for a soft, organic line. */
function smoothLine(pts: Array<{ x: number; y: number }>): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const trendLine = computed(() => smoothLine(trendPoints.value));
const trendArea = computed(() => {
  const pts = trendPoints.value;
  if (pts.length < 2) return "";
  return `${trendLine.value} L${pts[pts.length - 1].x.toFixed(1)} ${TREND_H} L${pts[0].x.toFixed(1)} ${TREND_H} Z`;
});
const trendLastPoint = computed(
  () => trendPoints.value[trendPoints.value.length - 1] ?? null,
);

const trendLatest = computed(() => {
  const vals = trendValues.value;
  return vals.length > 0 ? vals[vals.length - 1] : null;
});
const trendDelta = computed(() => {
  const vals = trendValues.value;
  if (vals.length < 2) return null;
  return vals[vals.length - 1] - vals[vals.length - 2];
});

const trendAxisLabels = computed(() => {
  const days = creditSeries.value.slice(-30).map((p) => p.day);
  if (days.length < 2) return [] as string[];
  const fmt = (unix: number) => {
    const d = new Date(unix * 1000);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };
  return [days[0], days[Math.floor((days.length - 1) / 2)], days[days.length - 1]].map(fmt);
});

/* ════════════════════════════════════════════════════════════════
   Project share — donut
   ════════════════════════════════════════════════════════════════ */

const DONUT_R = 52;
const DONUT_C = 2 * Math.PI * DONUT_R;

const projectShares = computed(() => {
  const total = totalCredit.value;
  return projectsStore.projects
    .map((p) => ({
      url: p.master_url,
      name: lookupProjectCard(p.master_url)?.name ?? p.project_name,
      credit: p.user_total_credit ?? 0,
      share: total > 0 ? (p.user_total_credit ?? 0) / total : 0,
    }))
    .filter((row) => row.credit > 0)
    .sort((a, b) => b.credit - a.credit);
});

const shareSegments = computed(() => {
  let acc = 0;
  return projectShares.value.map((row, idx) => {
    const start = acc;
    acc += row.share;
    const length = Math.max(row.share * DONUT_C - 3, 1);
    return {
      ...row,
      color: colorForIndex(idx),
      dash: `${length.toFixed(2)} ${DONUT_C.toFixed(2)}`,
      offset: (-start * DONUT_C).toFixed(2),
    };
  });
});

/* ════════════════════════════════════════════════════════════════
   Machine health
   ════════════════════════════════════════════════════════════════ */

const cpuLabel = computed(() => {
  const h = hostInfo.value;
  if (!h) return t("overview.machine.loading");
  const model = (h.p_model ?? "")
    .replace(/\(R\)|\(TM\)|CPU|@.*$/gi, "")
    .replace(/\[.*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${h.p_ncpus} 核${model ? ` · ${model}` : ""}`;
});

const gpuLabel = computed(() => {
  const coprocs = hostInfo.value?.coprocs ?? [];
  const gpu = coprocs.find((c) => /GPU|CUDA|OpenCL/i.test(c.coproc_type));
  if (!gpu) return t("overview.machine.noGpu");
  return `${gpu.name}${gpu.count > 1 ? ` ×${gpu.count}` : ""}`;
});

const memoryLabel = computed(() => {
  const h = hostInfo.value;
  if (!h) return "—";
  return formatBytes(h.m_nbytes);
});

const diskFreeRatio = computed(() => {
  const h = hostInfo.value;
  if (!h || !h.d_total) return null;
  return h.d_free / h.d_total;
});

const diskUsageText = computed(() => {
  const h = hostInfo.value;
  if (!h) return "—";
  return `${formatBytes(h.d_free)} / ${formatBytes(h.d_total)}`;
});

const diskTone = computed<"ok" | "warn" | "bad">(() => {
  const ratio = diskFreeRatio.value;
  if (ratio == null) return "ok";
  if (ratio < 0.03) return "bad";
  if (ratio < 0.1) return "warn";
  return "ok";
});

const overallTone = computed<"ok" | "warn" | "bad">(() => {
  const tones: Array<"ok" | "warn" | "bad"> = [diskTone.value];
  if (successRate.value != null && successRate.value < 0.9) tones.push("warn");
  if (tones.includes("bad")) return "bad";
  if (tones.includes("warn")) return "warn";
  return "ok";
});

const overallLabel = computed(() => {
  if (overallTone.value === "bad") return t("overview.health.bad");
  if (overallTone.value === "warn") return t("overview.health.warn");
  return t("overview.health.ok");
});

/* ════════════════════════════════════════════════════════════════
   Notices
   ════════════════════════════════════════════════════════════════ */

const recentNotices = computed<Notice[]>(() =>
  [...noticesStore.notices]
    .sort((a, b) => (b.create_time ?? 0) - (a.create_time ?? 0))
    .slice(0, 3),
);

function noticeTone(n: Notice): string {
  return n.category === "client" ? "warn" : "info";
}

/* ════════════════════════════════════════════════════════════════
   Navigation helpers
   ════════════════════════════════════════════════════════════════ */

function go(path: string) {
  router.push(path);
}

async function openProjectSite(masterUrl: string) {
  const link = projectHomeLink(masterUrl);
  if (!link) return;
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(link);
  } catch {
    window.open(link, "_blank", "noopener");
  }
}

const connected = computed(() => connection.state === CONNECTION_STATE.CONNECTED);

/* ════════════════════════════════════════════════════════════════
   Ring geometry
   ════════════════════════════════════════════════════════════════ */

const HERO_R = 56;
const HERO_C = 2 * Math.PI * HERO_R;
const MINI_R = 30;
const MINI_C = 2 * Math.PI * MINI_R;

const primaryProgress = computed(() =>
  primaryTask.value ? progressOf(primaryTask.value) : 0,
);
const heroDashOffset = computed(() => HERO_C * (1 - primaryProgress.value));
const successRatio = computed(() => successRate.value ?? 0);
const miniSlotsOffset = computed(() => MINI_C * (1 - slotRatio.value));
const miniSuccessOffset = computed(() => MINI_C * (1 - successRatio.value));
</script>

<template>
  <div class="overview">
    <p v-if="!connected" class="offline-note glass-soft">
      <CircleAlert :size="15" :stroke-width="1.7" />
      {{ t("overview.offline") }}
    </p>

    <div class="overview-grid">
      <!-- ── Hero: current task ───────────────────────────────── -->
      <section v-if="primaryTask" class="hero glass">
        <header class="hero-top">
          <div class="eyebrow">
            <span class="state-dot" :class="`tone-${runTone}`"></span>
            <span class="eyebrow-text">{{ runStateLabel }}</span>
            <span v-if="runningTasks.length > 0" class="eyebrow-dim">
              · {{ t("overview.taskCount", { n: runningTasks.length }) }}
            </span>
          </div>
          <div class="hero-actions">
            <span v-if="isSuspended" class="chip chip-warn">
              {{ suspendReason }}
            </span>
            <button
              type="button"
              class="run-toggle"
              :aria-label="isPaused ? t('overview.resume') : t('overview.pause')"
              @click="togglePause"
            >
              <component :is="isPaused ? Play : Pause" :size="13" :stroke-width="2" />
              <span>{{ isPaused ? t("overview.resume") : t("overview.pause") }}</span>
            </button>
          </div>
        </header>

        <div class="hero-main">
          <div class="hero-copy">
            <div class="hero-project-row">
              <span class="hero-project">{{ nameFor(primaryTask) }}</span>
              <span v-if="isGpuTask(primaryTask)" class="chip">GPU</span>
            </div>
            <div class="hero-wu" :title="primaryTask.wu_name">
              {{ primaryTask.wu_name }}
            </div>
            <dl class="hero-stats">
              <div>
                <dt>{{ t("overview.eta") }}</dt>
                <dd>{{ formatEta(primaryTask.estimated_cpu_time_remaining) }}</dd>
              </div>
              <div>
                <dt>{{ t("overview.elapsed") }}</dt>
                <dd>{{ formatDurationShort(primaryTask.elapsed_time) }}</dd>
              </div>
            </dl>
          </div>

          <div class="hero-ring" role="img" :aria-label="formatPercent(primaryProgress)">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <defs>
                <linearGradient id="hero-ring-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stop-color="#6fc3ff" />
                  <stop offset="100%" stop-color="#c9ecff" />
                </linearGradient>
              </defs>
              <circle
                class="ring-track"
                cx="70"
                cy="70"
                :r="HERO_R"
                fill="none"
                stroke-width="7"
              />
              <circle
                class="ring-value-stroke"
                cx="70"
                cy="70"
                :r="HERO_R"
                fill="none"
                stroke="url(#hero-ring-grad)"
                stroke-width="7"
                stroke-linecap="round"
                :stroke-dasharray="HERO_C"
                :stroke-dashoffset="heroDashOffset"
                transform="rotate(-90 70 70)"
              />
            </svg>
            <div class="hero-ring-center">
              <span class="hero-pct">{{ Math.round(primaryProgress * 100) }}<em>%</em></span>
              <span class="hero-ring-label">{{ t("overview.currentTask") }}</span>
            </div>
          </div>
        </div>

        <div v-if="secondaryTasks.length > 0" class="hero-secondary">
          <div class="secondary-label">{{ t("overview.alsoRunning") }}</div>
          <ul class="secondary-list">
            <li
              v-for="task in secondaryTasks"
              :key="`${task.project_url}:${task.name}`"
              class="secondary-row"
            >
              <span class="secondary-name">
                {{ nameFor(task) }}
                <span v-if="isGpuTask(task)" class="mini-tag">GPU</span>
              </span>
              <div class="mini-track">
                <div
                  class="mini-fill"
                  :style="{ width: `${progressOf(task) * 100}%` }"
                ></div>
              </div>
              <span class="secondary-pct">{{ formatPercent(progressOf(task)) }}</span>
            </li>
            <li
              v-if="hiddenTaskCount > 0"
              class="secondary-row more-row"
              @click="go('/tasks')"
            >
              <span class="secondary-name">
                {{ t("overview.moreTasks", { n: hiddenTaskCount }) }}
              </span>
            </li>
          </ul>
        </div>
      </section>

      <section v-else class="hero hero-empty glass">
        <div class="hero-top">
          <div class="eyebrow">
            <span class="state-dot tone-idle"></span>
            <span class="eyebrow-text">{{ runStateLabel }}</span>
          </div>
          <button
            type="button"
            class="run-toggle"
            :aria-label="isPaused ? t('overview.resume') : t('overview.pause')"
            @click="togglePause"
          >
            <component :is="isPaused ? Play : Pause" :size="13" :stroke-width="2" />
            <span>{{ isPaused ? t("overview.resume") : t("overview.pause") }}</span>
          </button>
        </div>
        <div class="hero-empty-body">
          <div class="hero-empty-ring">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <circle class="ring-track" cx="70" cy="70" :r="HERO_R" fill="none" stroke-width="7" />
            </svg>
            <Play :size="30" :stroke-width="1.3" />
          </div>
          <span class="hero-empty-title">{{ t("overview.noActiveTask") }}</span>
        </div>
      </section>

      <!-- ── Compute rings ────────────────────────────────────── -->
      <section class="compute glass">
        <div class="card-head">
          <span class="card-eyebrow">{{ t("overview.computeTitle") }}</span>
          <span class="card-badge" :class="`tone-${overallTone}`">{{ overallLabel }}</span>
        </div>
        <div class="rings-row">
          <div class="mini-ring">
            <svg viewBox="0 0 76 76" aria-hidden="true">
              <circle class="ring-track" cx="38" cy="38" :r="MINI_R" fill="none" stroke-width="5.5" />
              <circle
                class="ring-value-stroke"
                cx="38"
                cy="38"
                :r="MINI_R"
                fill="none"
                stroke="#9bd8ff"
                stroke-width="5.5"
                stroke-linecap="round"
                :stroke-dasharray="MINI_C"
                :stroke-dashoffset="miniSlotsOffset"
                transform="rotate(-90 38 38)"
              />
            </svg>
            <div class="mini-ring-center">
              <span class="mini-ring-value">{{ executingTasks.length }}</span>
              <span class="mini-ring-total">/ {{ loadedTasks.length }}</span>
            </div>
          </div>
          <div class="mini-ring">
            <svg viewBox="0 0 76 76" aria-hidden="true">
              <circle class="ring-track" cx="38" cy="38" :r="MINI_R" fill="none" stroke-width="5.5" />
              <circle
                class="ring-value-stroke"
                cx="38"
                cy="38"
                :r="MINI_R"
                fill="none"
                stroke="#7ce0b8"
                stroke-width="5.5"
                stroke-linecap="round"
                :stroke-dasharray="MINI_C"
                :stroke-dashoffset="miniSuccessOffset"
                transform="rotate(-90 38 38)"
              />
            </svg>
            <div class="mini-ring-center">
              <span class="mini-ring-value">
                {{ successRate == null ? "—" : Math.round(successRate * 100) }}<em v-if="successRate != null">%</em>
              </span>
            </div>
          </div>
        </div>
        <div class="rings-legend">
          <span>{{ t("overview.activeSlots") }}</span>
          <span>{{ t("overview.successRate") }}</span>
        </div>
      </section>

      <!-- ── Machine health ───────────────────────────────────── -->
      <section class="health glass">
        <div class="card-head">
          <span class="card-eyebrow">{{ t("overview.machine.title") }}</span>
          <span class="health-state" :class="`tone-${overallTone}`">
            <span class="state-dot" :class="`tone-${overallTone}`"></span>
            {{ overallLabel }}
          </span>
        </div>

        <ul class="health-list">
          <li class="health-row">
            <span class="health-icon"><Cpu :size="16" :stroke-width="1.6" /></span>
            <div class="health-copy">
              <span class="health-label">{{ t("overview.machine.cpu") }}</span>
              <span class="health-value" :title="cpuLabel">{{ cpuLabel }}</span>
            </div>
          </li>
          <li class="health-row">
            <span class="health-icon"><Monitor :size="16" :stroke-width="1.6" /></span>
            <div class="health-copy">
              <span class="health-label">{{ t("overview.machine.gpu") }}</span>
              <span class="health-value" :title="gpuLabel">{{ gpuLabel }}</span>
            </div>
          </li>
          <li class="health-row">
            <span class="health-icon"><MemoryStick :size="16" :stroke-width="1.6" /></span>
            <div class="health-copy">
              <span class="health-label">{{ t("overview.machine.memory") }}</span>
              <span class="health-value">{{ memoryLabel }}</span>
            </div>
          </li>
          <li class="health-row health-row-disk">
            <span class="health-icon"><HardDrive :size="16" :stroke-width="1.6" /></span>
            <div class="health-copy">
              <span class="health-label">
                {{ t("overview.diskUsage") }}
                <span class="health-sub">{{ diskUsageText }}</span>
              </span>
              <div class="disk-track">
                <div
                  class="disk-fill"
                  :class="`tone-${diskTone}`"
                  :style="{ width: `${Math.max(0, Math.min(1, 1 - (diskFreeRatio ?? 0))) * 100}%` }"
                ></div>
              </div>
            </div>
          </li>
        </ul>
      </section>

      <!-- ── Four metric cards ────────────────────────────────── -->
      <button type="button" class="metric m1 glass" @click="go('/statistics')">
        <div class="metric-top">
          <span class="metric-label">{{ t("overview.metric.totalCredit") }}</span>
          <ArrowUpRight :size="15" :stroke-width="1.7" class="metric-arrow" />
        </div>
        <div class="metric-value">
          {{ formatCreditParts(totalCredit).value }}<em>{{ formatCreditParts(totalCredit).unit }}</em>
        </div>
        <svg class="spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true">
          <path v-if="sparkPath(userSeries)" :d="sparkPath(userSeries)" class="spark-line accent" />
        </svg>
      </button>

      <button type="button" class="metric m2 glass" @click="go('/host')">
        <div class="metric-top">
          <span class="metric-label">{{ t("overview.metric.hostCredit") }}</span>
          <ArrowUpRight :size="15" :stroke-width="1.7" class="metric-arrow" />
        </div>
        <div class="metric-value">
          {{ formatCreditParts(hostCredit).value }}<em>{{ formatCreditParts(hostCredit).unit }}</em>
        </div>
        <svg class="spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true">
          <path v-if="sparkPath(hostSeries)" :d="sparkPath(hostSeries)" class="spark-line mint" />
        </svg>
      </button>

      <div class="metric m3 glass">
        <div class="metric-top">
          <span class="metric-label">{{ t("overview.metric.dailyCredit") }}</span>
        </div>
        <div class="metric-value">
          {{ formatCreditParts(dailyCredit).value }}<em>{{ formatCreditParts(dailyCredit).unit }}</em>
        </div>
        <svg class="spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true">
          <path v-if="sparkPath(expavgSeries)" :d="sparkPath(expavgSeries)" class="spark-line violet" />
        </svg>
      </div>

      <div class="metric m4 glass">
        <div class="metric-top">
          <span class="metric-label">{{ t("overview.metric.completedTasks") }}</span>
        </div>
        <div class="metric-value">
          {{ formatCreditParts(jobCounts.ok).value }}<em>{{ formatCreditParts(jobCounts.ok).unit }}</em>
        </div>
        <div class="metric-foot">
          <span class="foot-dot ok"></span>{{ t("overview.okLabel") }} {{ jobCounts.ok.toLocaleString("zh-CN") }}
          <span class="foot-dot bad"></span>{{ t("overview.errLabel") }} <span class="foot-bad">{{ jobCounts.err }}</span>
        </div>
      </div>

      <!-- ── Project share ────────────────────────────────────── -->
      <section class="share glass">
        <div class="card-head">
          <span class="card-eyebrow">{{ t("overview.share.title") }}</span>
        </div>
        <div v-if="projectShares.length > 0" class="share-body">
          <div class="donut">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <circle cx="70" cy="70" :r="DONUT_R" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="13" />
              <circle
                v-for="seg in shareSegments"
                :key="seg.url"
                cx="70"
                cy="70"
                :r="DONUT_R"
                fill="none"
                :stroke="seg.color"
                stroke-width="13"
                :stroke-dasharray="seg.dash"
                :stroke-dashoffset="seg.offset"
                transform="rotate(-90 70 70)"
              />
            </svg>
            <div class="donut-center">
              <span class="donut-value">{{ formatCreditParts(totalCredit).value }}</span>
              <span class="donut-unit">{{ formatCreditParts(totalCredit).unit }}</span>
            </div>
          </div>
          <ul class="share-list">
            <li v-for="seg in shareSegments" :key="seg.url" class="share-row">
              <button
                type="button"
                class="share-row-btn"
                :title="`${seg.name} · ${t('overview.share.open')}`"
                @click="openProjectSite(seg.url)"
              >
                <span class="legend-dot" :style="{ background: seg.color }"></span>
                <span class="share-name">{{ seg.name }}</span>
                <span class="share-pct">{{ formatPercent(seg.share) }}</span>
              </button>
              <div class="share-track">
                <div
                  class="share-fill"
                  :style="{ width: `${seg.share * 100}%`, background: seg.color }"
                ></div>
              </div>
            </li>
          </ul>
        </div>
        <p v-else class="empty-note">{{ t("overview.share.empty") }}</p>
      </section>

      <!-- ── 30-day trend ─────────────────────────────────────── -->
      <section class="trend glass">
        <div class="card-head">
          <span class="card-eyebrow">{{ t("overview.trendTitle") }}</span>
          <span v-if="trendDelta != null" class="trend-delta">
            {{ t("overview.todayGain") }}
            <strong>+{{ formatCreditParts(trendDelta).value }}{{ formatCreditParts(trendDelta).unit }}</strong>
          </span>
        </div>

        <template v-if="trendPoints.length > 1">
          <div class="trend-figure">
            {{ formatCreditParts(trendLatest ?? 0).value
            }}<em>{{ formatCreditParts(trendLatest ?? 0).unit }}</em>
          </div>
          <div class="trend-chart">
            <svg :viewBox="`0 0 ${TREND_W} ${TREND_H}`" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="trend-area-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#9bd8ff" stop-opacity="0.34" />
                  <stop offset="100%" stop-color="#9bd8ff" stop-opacity="0" />
                </linearGradient>
                <linearGradient id="trend-line-grad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stop-color="#6fc3ff" />
                  <stop offset="100%" stop-color="#c9ecff" />
                </linearGradient>
              </defs>
              <line x1="0" :y1="TREND_H * 0.33" :x2="TREND_W" :y2="TREND_H * 0.33" class="grid-line" />
              <line x1="0" :y1="TREND_H * 0.66" :x2="TREND_W" :y2="TREND_H * 0.66" class="grid-line" />
              <path :d="trendArea" fill="url(#trend-area-grad)" />
              <path
                :d="trendLine"
                fill="none"
                stroke="url(#trend-line-grad)"
                stroke-width="2"
                stroke-linecap="round"
                vector-effect="non-scaling-stroke"
              />
            </svg>
            <span
              v-if="trendLastPoint"
              class="trend-dot"
              :style="{
                left: `${(trendLastPoint.x / TREND_W) * 100}%`,
                top: `${(trendLastPoint.y / TREND_H) * 100}%`,
              }"
            ></span>
          </div>
          <div class="trend-axis">
            <span v-for="label in trendAxisLabels" :key="label">{{ label }}</span>
          </div>
        </template>
        <p v-else class="empty-note">{{ t("overview.noTrendData") }}</p>
      </section>

      <!-- ── Recent notices ───────────────────────────────────── -->
      <section class="notices glass">
        <div class="card-head">
          <span class="card-eyebrow">{{ t("overview.recentNotices") }}</span>
          <button type="button" class="text-link" @click="go('/notices')">
            {{ t("overview.viewAll") }}
            <ArrowUpRight :size="12" :stroke-width="2" />
          </button>
        </div>
        <ul v-if="recentNotices.length > 0" class="notice-list">
          <li v-for="n in recentNotices" :key="n.seqno" class="notice-row">
            <span class="notice-icon" :class="`tone-${noticeTone(n)}`">
              <component :is="n.category === 'client' ? Server : Bell" :size="14" :stroke-width="1.7" />
            </span>
            <div class="notice-copy">
              <span class="notice-title" :title="n.title">{{ n.title }}</span>
              <span class="notice-meta">
                {{ n.project_name || "BOINC" }} · {{ formatRelativeTime(n.create_time) }}
              </span>
            </div>
          </li>
        </ul>
        <p v-else class="empty-note">{{ t("overview.noNotices") }}</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.overview {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 2px 6px;
  scrollbar-gutter: stable;
}

.offline-note {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 14px;
  font-size: 12px;
  color: var(--color-warning-text);
}

/* ════════════════════════════════════════════════════════════════
   Grid — 12 columns on wide screens
   ════════════════════════════════════════════════════════════════ */

.overview-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  grid-template-areas:
    "hero hero hero hero hero hero compute compute compute health health health"
    "hero hero hero hero hero hero m1 m1 m1 m2 m2 m2"
    "m3 m3 m3 m4 m4 m4 share share share share share share"
    "trend trend trend trend trend trend trend trend notice notice notice notice";
  gap: 14px;
  align-items: stretch;
}

.hero {
  grid-area: hero;
}
.hero-empty {
  grid-area: hero;
  display: flex;
  flex-direction: column;
}
.compute {
  grid-area: compute;
}
.health {
  grid-area: health;
}
.m1 {
  grid-area: m1;
}
.m2 {
  grid-area: m2;
}
.m3 {
  grid-area: m3;
}
.m4 {
  grid-area: m4;
}
.share {
  grid-area: share;
}
.trend {
  grid-area: trend;
}
.notices {
  grid-area: notice;
}

/* ════════════════════════════════════════════════════════════════
   Shared bits
   ════════════════════════════════════════════════════════════════ */

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 9px;
}

.card-eyebrow {
  font: var(--font-label);
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
  white-space: nowrap;
}

.card-badge {
  font: var(--font-label);
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: var(--color-text-secondary);
}
.card-badge.tone-ok,
.health-state.tone-ok {
  color: var(--color-success-text);
}
.card-badge.tone-warn,
.health-state.tone-warn {
  color: var(--color-warning-text);
}
.card-badge.tone-bad,
.health-state.tone-bad {
  color: var(--color-danger-text);
}

.state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--color-text-tertiary);
}
.state-dot.tone-ok {
  background: var(--color-success);
  box-shadow: 0 0 10px rgba(124, 224, 184, 0.9);
}
.state-dot.tone-warn {
  background: var(--color-warning);
  box-shadow: 0 0 10px rgba(240, 198, 116, 0.85);
}
.state-dot.tone-bad {
  background: var(--color-danger);
  box-shadow: 0 0 10px rgba(255, 143, 163, 0.85);
}
.state-dot.tone-idle {
  background: var(--color-text-tertiary);
}

.chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  font: var(--font-label);
  letter-spacing: 0.05em;
  color: var(--color-text-secondary);
  white-space: nowrap;
}
.chip-warn {
  border-color: rgba(240, 198, 116, 0.35);
  background: var(--color-warning-light);
  color: var(--color-warning-text);
}

.empty-note {
  font-size: 12px;
  color: var(--color-text-tertiary);
  padding: 14px 0 4px;
}

/* ════════════════════════════════════════════════════════════════
   Hero — current task
   ════════════════════════════════════════════════════════════════ */

.hero {
  display: flex;
  flex-direction: column;
  padding: 16px 22px 14px;
  min-height: 250px;
  background:
    radial-gradient(420px 260px at 88% 10%, rgba(155, 216, 255, 0.16), transparent 70%),
    var(--glass-bg);
}

.hero-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: var(--font-label);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-secondary);
}
.eyebrow-text {
  color: var(--color-text-primary);
}
.eyebrow-dim {
  color: var(--color-text-tertiary);
}

.hero-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.run-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.07);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background var(--transition-fast),
    border-color var(--transition-fast),
    transform var(--transition-fast);
}
.run-toggle:hover {
  background: rgba(255, 255, 255, 0.13);
  border-color: rgba(255, 255, 255, 0.28);
  transform: translateY(-1px);
}

.hero-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  flex: 1;
  margin-top: 8px;
  min-width: 0;
}

.hero-copy {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
}

.hero-project-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.hero-project {
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--color-accent);
}

.hero-wu {
  font-family: var(--font-mono);
  font-size: 15px;
  letter-spacing: 0.01em;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hero-stats {
  display: flex;
  gap: 26px;
  margin-top: 8px;
}
.hero-stats dt {
  font: var(--font-label);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
  margin-bottom: 2px;
}
.hero-stats dd {
  font-size: 15px;
  font-weight: 400;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.hero-ring {
  position: relative;
  width: 132px;
  height: 132px;
  flex-shrink: 0;
}
.hero-ring svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 0 14px rgba(111, 195, 255, 0.18));
}
.ring-track {
  stroke: rgba(255, 255, 255, 0.09);
}
.ring-value-stroke {
  transition: stroke-dashoffset 0.6s cubic-bezier(0.22, 0.61, 0.36, 1);
  filter: drop-shadow(0 0 6px rgba(155, 216, 255, 0.55));
}
.hero-ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
}
.hero-pct {
  font-size: 34px;
  font-weight: 300;
  line-height: 1;
  letter-spacing: -0.01em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}
.hero-pct em {
  font-style: normal;
  font-size: 14px;
  font-weight: 400;
  color: var(--color-text-tertiary);
  margin-left: 1px;
}
.hero-ring-label {
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--color-text-tertiary);
}

.hero-secondary {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.secondary-label {
  font: var(--font-label);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
  margin-bottom: 8px;
}
.secondary-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.secondary-row {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12.5px;
  color: var(--color-text-secondary);
}
.secondary-name {
  width: 150px;
  flex-shrink: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mini-tag {
  margin-left: 6px;
  padding: 1px 5px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 9.5px;
  letter-spacing: 0.05em;
  color: var(--color-text-tertiary);
}
.mini-track {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.mini-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6fc3ff, #c9ecff);
  box-shadow: 0 0 10px rgba(111, 195, 255, 0.55);
  transition: width 0.6s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.secondary-pct {
  width: 44px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary);
  flex-shrink: 0;
}
.more-row {
  cursor: pointer;
  color: var(--color-accent);
  justify-content: flex-end;
}

.hero-empty-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--color-text-tertiary);
  padding: 18px 0 8px;
}
.hero-empty-ring {
  position: relative;
  width: 110px;
  height: 110px;
  display: grid;
  place-items: center;
}
.hero-empty-ring svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.hero-empty-title {
  font-size: 13px;
  color: var(--color-text-secondary);
}

/* ════════════════════════════════════════════════════════════════
   Compute rings
   ════════════════════════════════════════════════════════════════ */

.compute {
  display: flex;
  flex-direction: column;
  padding: 14px 18px 10px;
}

.rings-row {
  display: flex;
  justify-content: space-around;
  align-items: center;
  gap: 8px;
  flex: 1;
  padding: 2px 0 4px;
}

.mini-ring {
  position: relative;
  width: 80px;
  height: 80px;
}
.mini-ring svg {
  width: 100%;
  height: 100%;
  display: block;
}
.mini-ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: baseline;
  justify-content: center;
  align-content: center;
  flex-wrap: wrap;
  padding-top: 27px;
  gap: 1px;
}
.mini-ring-value {
  font-size: 22px;
  font-weight: 300;
  line-height: 1;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}
.mini-ring-value em {
  font-style: normal;
  font-size: 11px;
  color: var(--color-text-tertiary);
}
.mini-ring-total {
  font-size: 11px;
  color: var(--color-text-tertiary);
}

.rings-legend {
  display: flex;
  justify-content: space-around;
  gap: 8px;
  font-size: 11px;
  letter-spacing: 0.03em;
  color: var(--color-text-tertiary);
  text-align: center;
}
.rings-legend span {
  flex: 1;
}

/* ════════════════════════════════════════════════════════════════
   Machine health
   ════════════════════════════════════════════════════════════════ */

.health {
  display: flex;
  flex-direction: column;
  padding: 13px 18px 11px;
}

.health-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: var(--font-label);
  letter-spacing: 0.06em;
}

.health-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 1;
  justify-content: center;
}

.health-row {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  min-width: 0;
}
.health-icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 8px;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.09);
  color: var(--color-accent);
}
.health-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.health-label {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font: var(--font-label);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
}
.health-sub {
  font-size: 11px;
  letter-spacing: 0;
  text-transform: none;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}
.health-value {
  font-size: 12.5px;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.disk-track {
  margin-top: 6px;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.disk-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6fc3ff, #c9ecff);
  transition: width 0.6s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.disk-fill.tone-warn {
  background: linear-gradient(90deg, #d9a84e, #f3d194);
}
.disk-fill.tone-bad {
  background: linear-gradient(90deg, #e07a90, #ffb3c1);
}

/* ════════════════════════════════════════════════════════════════
   Metric cards
   ════════════════════════════════════════════════════════════════ */

.metric {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: left;
  gap: 1px;
  padding: 12px 18px 8px;
  min-height: 92px;
  font-family: inherit;
  color: inherit;
  cursor: default;
  overflow: hidden;
  transition:
    transform var(--transition-normal),
    border-color var(--transition-normal),
    background var(--transition-normal);
}
button.metric {
  cursor: pointer;
}
.metric:hover {
  transform: translateY(-1px);
  border-color: rgba(255, 255, 255, 0.22);
}
.metric:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 2px;
}

.metric-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.metric-label {
  font: var(--font-label);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
}
.metric-arrow {
  color: var(--color-text-tertiary);
  opacity: 0.7;
  transition: opacity var(--transition-fast), transform var(--transition-fast);
}
button.metric:hover .metric-arrow {
  opacity: 1;
  transform: translate(1px, -1px);
}

.metric-value {
  font-size: 34px;
  font-weight: 300;
  line-height: 1.08;
  letter-spacing: -0.01em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.metric-value em {
  font-style: normal;
  font-size: 14px;
  font-weight: 400;
  color: var(--color-text-tertiary);
  margin-left: 3px;
}

.spark {
  width: 100%;
  height: 22px;
  margin-top: auto;
  overflow: visible;
}
.spark-line {
  fill: none;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
  vector-effect: non-scaling-stroke;
}
.spark-line.accent {
  stroke: #9bd8ff;
  filter: drop-shadow(0 0 5px rgba(155, 216, 255, 0.55));
}
.spark-line.mint {
  stroke: #7ce0b8;
  filter: drop-shadow(0 0 5px rgba(124, 224, 184, 0.45));
}
.spark-line.violet {
  stroke: #b3aefc;
  filter: drop-shadow(0 0 5px rgba(179, 174, 252, 0.45));
}

.metric-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}
.foot-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-success);
  box-shadow: 0 0 8px rgba(124, 224, 184, 0.8);
}
.foot-dot.bad {
  margin-left: 6px;
  background: var(--color-danger);
  box-shadow: 0 0 8px rgba(255, 143, 163, 0.7);
}
.foot-bad {
  color: var(--color-danger-text);
}

/* ════════════════════════════════════════════════════════════════
   Project share
   ════════════════════════════════════════════════════════════════ */

.share {
  padding: 12px 20px 10px;
  display: flex;
  flex-direction: column;
}

.share-body {
  display: flex;
  align-items: center;
  gap: 22px;
  flex: 1;
}

.donut {
  position: relative;
  width: 88px;
  height: 88px;
  flex-shrink: 0;
}
.donut svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 0 12px rgba(111, 195, 255, 0.14));
}
.donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
}
.donut-value {
  font-size: 21px;
  font-weight: 300;
  line-height: 1;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}
.donut-unit {
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--color-text-tertiary);
}

.share-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: 1;
  min-width: 0;
}
.share-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.share-row-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  min-width: 0;
}
.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: 0 0 8px currentColor;
}
.share-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--color-text-secondary);
}
.share-row-btn:hover .share-name {
  color: var(--color-text-primary);
}
.share-pct {
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  font-size: 12.5px;
  flex-shrink: 0;
}
.share-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}
.share-fill {
  height: 100%;
  border-radius: 999px;
  opacity: 0.9;
  transition: width 0.6s cubic-bezier(0.22, 0.61, 0.36, 1);
}

/* ════════════════════════════════════════════════════════════════
   30-day trend
   ════════════════════════════════════════════════════════════════ */

.trend {
  padding: 12px 20px 8px;
  display: flex;
  flex-direction: column;
  min-height: 148px;
}
.trend-delta {
  font: var(--font-label);
  letter-spacing: 0.04em;
  color: var(--color-text-tertiary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.trend-delta strong {
  color: var(--color-success-text);
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--color-success-light);
}
.trend-figure {
  font-size: 28px;
  font-weight: 300;
  line-height: 1.05;
  letter-spacing: -0.01em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  margin-bottom: 4px;
}
.trend-figure em {
  font-style: normal;
  font-size: 13px;
  color: var(--color-text-tertiary);
  margin-left: 3px;
}
.trend-chart {
  position: relative;
  flex: 1;
  min-height: 54px;
}
.trend-chart svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.grid-line {
  stroke: rgba(255, 255, 255, 0.08);
  stroke-width: 1;
  stroke-dasharray: 3 5;
  vector-effect: non-scaling-stroke;
}
.trend-dot {
  position: absolute;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: #d6efff;
  box-shadow: 0 0 0 4px rgba(155, 216, 255, 0.22), 0 0 16px rgba(155, 216, 255, 0.9);
}
.trend-axis {
  display: flex;
  justify-content: space-between;
  margin-top: 4px;
  font-size: 10.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}

/* ════════════════════════════════════════════════════════════════
   Notices
   ════════════════════════════════════════════════════════════════ */

.notices {
  padding: 12px 18px 8px;
  display: flex;
  flex-direction: column;
  min-height: 148px;
}

.text-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0;
  border: none;
  background: none;
  font-family: inherit;
  font-size: 11px;
  letter-spacing: 0.03em;
  color: var(--color-accent);
  cursor: pointer;
  opacity: 0.9;
}
.text-link:hover {
  opacity: 1;
  text-decoration: none;
}

.notice-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  justify-content: center;
}
.notice-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.notice-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 9px;
  flex-shrink: 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.06);
}
.notice-icon.tone-info {
  color: var(--color-accent);
}
.notice-icon.tone-warn {
  color: var(--color-warning);
  background: var(--color-warning-light);
  border-color: rgba(240, 198, 116, 0.25);
}
.notice-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.notice-title {
  font-size: 12.5px;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.notice-meta {
  font-size: 11px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ════════════════════════════════════════════════════════════════
   Responsive: medium (900–1179) → 6-column layout
   ════════════════════════════════════════════════════════════════ */

@media (max-width: 1179px) {
  .overview-grid {
    grid-template-columns: repeat(6, minmax(0, 1fr));
    grid-template-areas:
      "hero hero hero hero hero hero"
      "compute compute compute health health health"
      "m1 m1 m1 m2 m2 m2"
      "m3 m3 m3 m4 m4 m4"
      "share share share share share share"
      "trend trend trend trend trend trend"
      "notice notice notice notice notice notice";
  }

  .share-body {
    gap: 26px;
  }
}

/* ════════════════════════════════════════════════════════════════
   Responsive: compact (< 900) → single column, metrics 2 × 2
   ════════════════════════════════════════════════════════════════ */

@media (max-width: 899px) {
  .overview {
    padding: 12px 12px 0;
  }

  .overview-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-areas:
      "hero hero"
      "compute compute"
      "health health"
      "m1 m2"
      "m3 m4"
      "share share"
      "trend trend"
      "notice notice";
    gap: 11px;
  }

  .hero {
    min-height: 0;
    padding: 18px 18px 16px;
  }

  .hero-main {
    gap: 12px;
  }

  .hero-ring {
    width: 108px;
    height: 108px;
  }

  .hero-pct {
    font-size: 28px;
  }

  .secondary-name {
    width: 112px;
  }

  .metric {
    min-height: 104px;
    padding: 14px 14px 10px;
  }

  .metric-value {
    font-size: 28px;
  }

  .compute {
    padding: 16px 16px 12px;
  }

  .rings-row {
    justify-content: space-evenly;
  }

  .health {
    padding: 16px;
  }

  .health-list {
    gap: 11px;
  }

  .share-body {
    flex-direction: column;
    align-items: center;
    gap: 14px;
  }

  .share-list {
    width: 100%;
  }

  .notices {
    min-height: 0;
  }

  .trend {
    min-height: 180px;
  }
}

@media (max-width: 480px) {
  .metric-value {
    font-size: 24px;
  }

  .hero-wu {
    font-size: 13px;
  }

  .hero-stats {
    gap: 16px;
  }
}
</style>