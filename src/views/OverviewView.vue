<script setup lang="ts">
/**
 * Overview — one glance, no noise.
 *
 * Only four things are shown on purpose: the current task and its single
 * progress bar, four headline numbers, credit share, and the 30-day trend.
 * Everything diagnostic lives in its own page.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert, Pause, Play } from "lucide-vue-next";
import { useTasksStore } from "../stores/tasks";
import { useProjectsStore } from "../stores/projects";
import { useClientStore } from "../stores/client";
import { useConnectionStore } from "../stores/connection";
import { useStatisticsStore } from "../stores/statistics";
import type { TaskResult } from "../types/boinc";
import { ACTIVE_TASK_STATE, CONNECTION_STATE, RUN_MODE } from "../types/boinc";
import { formatCreditParts, formatPercent } from "../utils/format";
import { lookupProjectCard } from "../utils/projectInfo";
import { colorForIndex } from "../constants/chartColors";

const { t } = useI18n();

const tasksStore = useTasksStore();
const projectsStore = useProjectsStore();
const clientStore = useClientStore();
const connection = useConnectionStore();
const statisticsStore = useStatisticsStore();

/* ── Current task ─────────────────────────────────────────────── */

const isPaused = computed(() => clientStore.status.task_mode === RUN_MODE.NEVER);
const connected = computed(() => connection.state === CONNECTION_STATE.CONNECTED);

function isExecuting(task: TaskResult): boolean {
  return (
    !!task.active_task &&
    task.active_task_state === ACTIVE_TASK_STATE.EXECUTING &&
    !task.suspended_via_gui &&
    !task.project_suspended_via_gui
  );
}

const loadedTasks = computed(() =>
  tasksStore.tasks.filter((task) => task.active_task),
);
const executingTasks = computed(() => loadedTasks.value.filter(isExecuting));

/** The most relevant task: first executing one, otherwise the first loaded. */
const primaryTask = computed(
  () => executingTasks.value[0] ?? loadedTasks.value[0] ?? null,
);

const primaryProgress = computed(() => {
  const task = primaryTask.value;
  if (!task) return 0;
  return Math.min(1, Math.max(0, task.fraction_done ?? 0));
});

async function togglePause() {
  await clientStore.setRunMode(isPaused.value ? RUN_MODE.AUTO : RUN_MODE.NEVER);
}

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

/* ── Headline numbers ─────────────────────────────────────────── */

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
const completedTasks = computed(() =>
  projectsStore.projects.reduce((sum, p) => sum + (p.njobs_success ?? 0), 0),
);

/* ── Daily statistics series ──────────────────────────────────── */

interface DayPoint {
  day: number;
  user: number;
}

const creditSeries = computed<DayPoint[]>(() => {
  const map = new Map<number, DayPoint>();
  for (const ps of statisticsStore.projectStats) {
    for (const d of ps.daily_statistics ?? []) {
      if (!Number.isFinite(d.day)) continue;
      const key = Math.round(d.day / 86400) * 86400;
      const cur = map.get(key) ?? { day: key, user: 0 };
      cur.user += d.user_total_credit ?? 0;
      map.set(key, cur);
    }
  }
  return [...map.values()].sort((a, b) => a.day - b.day);
});

/* ── Credit share ─────────────────────────────────────────────── */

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
    .sort((a, b) => b.credit - a.credit)
    .slice(0, 4)
    .map((row, index) => ({ ...row, color: colorForIndex(index) }));
});

/* ── 30-day trend ─────────────────────────────────────────────── */

const TREND_W = 640;
const TREND_H = 110;
const TREND_PAD = 8;

const trendValues = computed(() =>
  creditSeries.value.slice(-30).map((p) => p.user),
);

const trendPoints = computed(() => {
  const vals = trendValues.value;
  if (vals.length < 2) return [] as Array<{ x: number; y: number }>;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  return vals.map((v, i) => ({
    x: (i / (vals.length - 1)) * TREND_W,
    y:
      TREND_H -
      TREND_PAD -
      ((v - min) / span) * (TREND_H - TREND_PAD * 2),
  }));
});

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
  return `${trendLine.value} L${TREND_W} ${TREND_H} L0 ${TREND_H} Z`;
});
const trendLatest = computed(() => {
  const vals = trendValues.value;
  return vals.length > 0 ? vals[vals.length - 1] : null;
});
</script>

<template>
  <div class="overview">
    <p v-if="!connected" class="offline-note glass-soft">
      <CircleAlert :size="15" :stroke-width="1.7" />
      {{ t("overview.offline") }}
    </p>

    <div class="overview-grid">
      <!-- One task, one bar. Nothing else. -->
      <section v-if="primaryTask" class="hero glass">
        <div class="hero-head">
          <div class="hero-copy">
            <span class="hero-project">{{ nameFor(primaryTask) }}</span>
            <span class="hero-task" :title="primaryTask.wu_name">
              {{ primaryTask.wu_name }}
            </span>
          </div>
          <button
            type="button"
            class="hero-toggle"
            :aria-label="isPaused ? t('overview.resume') : t('overview.pause')"
            @click="togglePause"
          >
            <component :is="isPaused ? Play : Pause" :size="14" :stroke-width="1.9" />
          </button>
        </div>
        <div
          class="hero-track"
          role="progressbar"
          :aria-valuenow="Math.round(primaryProgress * 100)"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuetext="formatPercent(primaryProgress)"
          :aria-label="primaryTask.wu_name"
        >
          <div
            class="hero-fill"
            :style="{ width: `${primaryProgress * 100}%` }"
          ></div>
        </div>
      </section>

      <section v-else class="hero hero-empty glass">
        <span class="hero-empty-title">{{ t("overview.noActiveTask") }}</span>
        <button
          type="button"
          class="hero-toggle"
          :aria-label="isPaused ? t('overview.resume') : t('overview.pause')"
          @click="togglePause"
        >
          <component :is="isPaused ? Play : Pause" :size="14" :stroke-width="1.9" />
        </button>
      </section>

      <!-- Four headline numbers, no sparkline clutter. -->
      <section class="metrics glass">
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.totalCredit") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(totalCredit).value }}<em>{{ formatCreditParts(totalCredit).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.hostCredit") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(hostCredit).value }}<em>{{ formatCreditParts(hostCredit).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.dailyCredit") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(dailyCredit).value }}<em>{{ formatCreditParts(dailyCredit).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.completedTasks") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(completedTasks).value }}<em>{{ formatCreditParts(completedTasks).unit }}</em>
          </span>
        </div>
      </section>

      <!-- Project share: names and bars only, no redundant donut. -->
      <section class="share glass">
        <header class="card-head">
          <span class="card-title">{{ t("overview.share.title") }}</span>
        </header>
        <ul v-if="projectShares.length > 0" class="share-list">
          <li v-for="seg in projectShares" :key="seg.url" class="share-row">
            <div class="share-meta">
              <span class="share-name">{{ seg.name }}</span>
              <span class="share-pct">{{ formatPercent(seg.share) }}</span>
            </div>
            <div class="share-track">
              <div
                class="share-fill"
                :style="{ width: `${seg.share * 100}%`, background: seg.color }"
              ></div>
            </div>
          </li>
        </ul>
        <p v-else class="empty-note">{{ t("overview.share.empty") }}</p>
      </section>

      <!-- 30-day trend: latest number + one line. -->
      <section class="trend glass">
        <header class="card-head">
          <span class="card-title">{{ t("overview.trendTitle") }}</span>
          <span v-if="trendLatest != null" class="trend-value">
            {{ formatCreditParts(trendLatest).value }}<em>{{ formatCreditParts(trendLatest).unit }}</em>
          </span>
        </header>
        <div v-if="trendPoints.length > 1" class="trend-chart">
          <svg
            :viewBox="`0 0 ${TREND_W} ${TREND_H}`"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="trend-line-grad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#8c8c92" />
                <stop offset="100%" stop-color="#ffffff" />
              </linearGradient>
              <linearGradient id="trend-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#dcdcde" stop-opacity="0.18" />
                <stop offset="100%" stop-color="#dcdcde" stop-opacity="0" />
              </linearGradient>
            </defs>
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
        </div>
        <p v-else class="empty-note">{{ t("overview.noTrendData") }}</p>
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
  padding: 2px 2px 8px;
  scrollbar-gutter: stable;
}

.offline-note {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 9px 14px;
  border-radius: 14px;
  font-size: 12px;
  color: var(--color-warning-text);
}

.overview-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}

/* ── Hero: task + single progress bar ─────────────────────────── */

.hero {
  grid-column: span 12;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 24px 24px;
}

.hero-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.hero-copy {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.hero-project {
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

.hero-task {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  letter-spacing: 0.01em;
}

.hero-toggle {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.07);
  color: var(--color-text-primary);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}

.hero-toggle:hover {
  background: rgba(255, 255, 255, 0.13);
  border-color: rgba(255, 255, 255, 0.22);
}

.hero-track {
  position: relative;
  height: 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.09);
  border: 1px solid rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.hero-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #8e8e94, #ffffff);
  transition: width 0.45s cubic-bezier(0.22, 0.8, 0.24, 1);
}

.hero-empty {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 18px 22px;
}

.hero-empty-title {
  font-size: 14px;
  color: var(--color-text-secondary);
}

/* ── Four headline numbers ────────────────────────────────────── */

.metrics {
  grid-column: span 12;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding: 4px 0;
}

.metric {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 16px 24px;
}

.metric + .metric::before {
  content: "";
  position: absolute;
  left: 0;
  top: 16px;
  bottom: 16px;
  width: 1px;
  background: rgba(255, 255, 255, 0.08);
}

.metric-label {
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--color-text-tertiary);
}

.metric-value {
  font-size: 30px;
  font-weight: 600;
  line-height: 1.05;
  letter-spacing: -0.025em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.metric-value em {
  margin-left: 2px;
  font-size: 0.5em;
  font-style: normal;
  font-weight: 500;
  color: var(--color-text-secondary);
}

/* ── Share & trend ────────────────────────────────────────────── */

.share {
  grid-column: span 5;
  padding: 20px 22px 22px;
}

.trend {
  grid-column: span 7;
  display: flex;
  flex-direction: column;
  padding: 20px 22px 18px;
}

.card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.card-title {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: var(--color-text-secondary);
}

.share-list {
  display: flex;
  flex-direction: column;
  gap: 15px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.share-row {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.share-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.share-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--color-text-primary);
}

.share-pct {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
}

.share-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}

.share-fill {
  height: 100%;
  border-radius: inherit;
}

.trend-value {
  font-size: 19px;
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.trend-value em {
  margin-left: 2px;
  font-size: 0.62em;
  font-style: normal;
  font-weight: 500;
  color: var(--color-text-secondary);
}

.trend-chart {
  flex: 1;
  min-height: 88px;
  display: flex;
  align-items: stretch;
}

.trend-chart svg {
  width: 100%;
  height: 100%;
  display: block;
}

.empty-note {
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-tertiary);
}

/* ── Compact layout ───────────────────────────────────────────── */

@media (max-width: 899px) {
  .overview {
    padding: 12px 12px 16px;
  }

  .overview-grid {
    gap: 10px;
  }

  .hero {
    gap: 14px;
    padding: 17px 18px 18px;
  }

  .hero-copy {
    gap: 10px;
  }

  .hero-project {
    font-size: 12px;
  }

  .hero-task {
    font-size: 14px;
  }

  .hero-empty {
    padding: 15px 18px;
  }

  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding: 2px 0;
  }

  .metric {
    padding: 14px 16px;
  }

  .metric:nth-child(odd)::before {
    display: none;
  }

  .metric:nth-child(n + 3) {
    border-top: 1px solid rgba(255, 255, 255, 0.07);
  }

  .metric-value {
    font-size: 24px;
  }

  .share,
  .trend {
    grid-column: span 12;
    padding: 16px 18px 18px;
  }

  .share-list {
    gap: 13px;
  }

  .trend-chart {
    min-height: 74px;
  }
}

@media (max-width: 480px) {
  .metric-value {
    font-size: 22px;
  }

  .metric {
    padding: 13px 14px;
  }
}
</style>