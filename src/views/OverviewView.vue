<script setup lang="ts">
/**
 * Overview — one glance, no noise.
 *
 * Only four things are shown on purpose: the active tasks with one combined
 * progress bar (plus one compact row per task), four headline numbers,
 * credit share, and the 30-day trend. Everything diagnostic lives elsewhere.
 */
import { computed, onMounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert, Pause, Play } from "lucide-vue-next";
import { useTasksStore } from "../stores/tasks";
import { useProjectsStore } from "../stores/projects";
import { useClientStore } from "../stores/client";
import { useConnectionStore } from "../stores/connection";
import { useStatisticsStore } from "../stores/statistics";
import { useHistoryStore } from "../stores/history";
import type { TaskResult } from "../types/boinc";
import { ACTIVE_TASK_STATE, CONNECTION_STATE, RUN_MODE } from "../types/boinc";
import { formatCreditParts, formatPercent } from "../utils/format";
import { canonicalProjectName } from "../utils/projectInfo";
import { colorForIndex } from "../constants/chartColors";
import {
  computeContributions,
  formatContributionAmount,
} from "../utils/contribution";

const { t, locale } = useI18n();

const tasksStore = useTasksStore();
const projectsStore = useProjectsStore();
const clientStore = useClientStore();
const connection = useConnectionStore();
const statisticsStore = useStatisticsStore();
const historyStore = useHistoryStore();

/* ── Active tasks ─────────────────────────────────────────────── */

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

/** Canonical, untranslated project name (WCG stays WCG). */
function nameFor(task: TaskResult): string {
  const fallback =
    projectNameByUrl.value.get(task.project_url) ?? t("overview.unknownProject");
  return canonicalProjectName(task.project_url, fallback);
}

function progressOf(task: TaskResult): number {
  return Math.min(1, Math.max(0, task.fraction_done ?? 0));
}

/** All executing tasks; if everything is suspended, all loaded tasks. */
const activeTasks = computed(() =>
  executingTasks.value.length > 0 ? executingTasks.value : loadedTasks.value,
);

const taskRows = computed(() =>
  activeTasks.value.map((task) => ({
    key: `${task.project_url}:${task.name}`,
    project: nameFor(task),
    name: task.wu_name || task.name,
    progress: progressOf(task),
  })),
);

const overallProgress = computed(() => {
  const rows = taskRows.value;
  if (rows.length === 0) return 0;
  return rows.reduce((sum, row) => sum + row.progress, 0) / rows.length;
});

const overallPercent = computed(() => Math.round(overallProgress.value * 100));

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

/* ── Contribution summary ─────────────────────────────────────── */

const contributionRows = computed(() =>
  computeContributions(projectsStore.projects).slice(0, 3),
);

function contributionUnit(unitKey: string): string {
  return t(`contribution.units.${unitKey}`);
}

/* ── Daily statistics series ──────────────────────────────────── */

interface DayPoint {
  day: number;
  user: number;
}

function localDayToUnix(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return 0;
  return new Date(y, m - 1, d).getTime() / 1000;
}

/** Server-side statistics (BOINC daily history), used as a fallback. */
const serverCreditSeries = computed<DayPoint[]>(() => {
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

/** Local history recorded on this machine; preferred once it has 2+ days. */
const localCreditSeries = computed<DayPoint[]>(() =>
  (historyStore.overview?.days ?? [])
    .map((d) => ({
      day: localDayToUnix(d.day),
      user: d.total_credit_end,
    }))
    .filter((p) => p.day > 0)
    .sort((a, b) => a.day - b.day),
);

const usingLocalHistory = computed(() => localCreditSeries.value.length >= 2);

const creditSeries = computed<DayPoint[]>(() =>
  usingLocalHistory.value ? localCreditSeries.value : serverCreditSeries.value,
);

onMounted(() => {
  void historyStore.fetchOverview(30);
});

watch(
  () => connected.value,
  (isConnected) => {
    if (isConnected) void historyStore.fetchOverview(30);
  },
);

/* ── Credit share ─────────────────────────────────────────────── */

const projectShares = computed(() => {
  const total = totalCredit.value;
  return projectsStore.projects
    .map((p) => ({
      url: p.master_url,
      name: canonicalProjectName(p.master_url, p.project_name),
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
      <!-- Current work at a glance: one overall bar + one compact row per task. -->
      <section v-if="taskRows.length > 0" class="hero glass">
        <div class="hero-head">
          <div class="hero-copy">
            <template v-if="taskRows.length === 1">
              <span class="hero-project">{{ taskRows[0].project }}</span>
              <span class="hero-task" :title="taskRows[0].name">
                {{ taskRows[0].name }}
              </span>
            </template>
            <template v-else>
              <span class="hero-summary">
                {{ t("overview.parallelTasks", { n: taskRows.length }) }}
              </span>
              <span class="hero-total">
                {{ t("overview.totalProgress") }}
                <strong>{{ overallPercent }}%</strong>
              </span>
            </template>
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
          :aria-valuenow="overallPercent"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuetext="formatPercent(overallProgress)"
          :aria-label="t('overview.totalProgress')"
        >
          <div
            class="hero-fill"
            :style="{ width: `${overallProgress * 100}%` }"
          ></div>
        </div>

        <ul
          v-if="taskRows.length > 1"
          class="task-list"
          :class="{ dense: taskRows.length > 4 }"
        >
          <li
            v-for="row in taskRows"
            :key="row.key"
            class="task-row"
            :title="`${row.project} · ${row.name}`"
          >
            <span class="task-project">{{ row.project }}</span>
            <span class="task-name">{{ row.name }}</span>
            <div class="task-bar">
              <div
                class="task-bar-fill"
                :style="{ width: `${row.progress * 100}%` }"
              ></div>
            </div>
            <span class="task-pct">{{ Math.round(row.progress * 100) }}%</span>
          </li>
        </ul>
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
            {{ formatCreditParts(totalCredit, locale).value }}<em>{{ formatCreditParts(totalCredit, locale).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.hostCredit") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(hostCredit, locale).value }}<em>{{ formatCreditParts(hostCredit, locale).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.dailyCredit") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(dailyCredit, locale).value }}<em>{{ formatCreditParts(dailyCredit, locale).unit }}</em>
          </span>
        </div>
        <div class="metric">
          <span class="metric-label">{{ t("overview.metric.completedTasks") }}</span>
          <span class="metric-value">
            {{ formatCreditParts(completedTasks, locale).value }}<em>{{ formatCreditParts(completedTasks, locale).unit }}</em>
          </span>
        </div>
      </section>

      <!-- Project-specific contribution summary. -->
      <section v-if="contributionRows.length > 0" class="contribution glass">
        <header class="card-head">
          <span class="card-title">{{ t("contribution.title") }}</span>
          <router-link to="/contribution" class="card-link">
            {{ t("contribution.viewAll") }}
          </router-link>
        </header>
        <ul class="contrib-list">
          <li
            v-for="item in contributionRows"
            :key="item.projectUrl"
            class="contrib-row"
          >
            <span class="contrib-name">{{ item.projectName }}</span>
            <span class="contrib-value">
              {{ item.tasks > 0 ? formatContributionAmount(item.amount, locale) : "—" }}
              <em>{{ contributionUnit(item.unitKey) }}</em>
            </span>
          </li>
        </ul>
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
            {{ formatCreditParts(trendLatest, locale).value }}<em>{{ formatCreditParts(trendLatest, locale).unit }}</em>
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
  gap: 16px;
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

.hero-summary {
  flex-shrink: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  letter-spacing: 0.01em;
}

.hero-total {
  font-size: 12.5px;
  color: var(--color-text-secondary);
  white-space: nowrap;
}

.hero-total strong {
  margin-left: 4px;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

/* Compact per-task rows for multi-task machines. */
.task-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px 28px;
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
}

.task-list.dense {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.task-row {
  display: grid;
  grid-template-columns: minmax(60px, auto) minmax(0, 1fr) 78px 34px;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.task-project {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-primary);
  white-space: nowrap;
}

.task-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--color-text-tertiary);
}

.task-bar {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}

.task-bar-fill {
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #8e8e94, #ffffff);
  transition: width 0.4s cubic-bezier(0.22, 0.8, 0.24, 1);
}

.task-pct {
  font-size: 11px;
  text-align: right;
  color: var(--color-text-secondary);
  font-variant-numeric: tabular-nums;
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

/* ── Contribution ─────────────────────────────────────────────── */

.contribution {
  grid-column: span 12;
  padding: 20px 22px 22px;
}

.card-link {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--color-text-tertiary);
  text-decoration: none;
  transition: color var(--transition-fast);
}

.card-link:hover {
  color: var(--color-text-primary);
}

.contrib-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px 18px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.contrib-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 11px 14px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.contrib-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--color-text-primary);
}

.contrib-value {
  flex-shrink: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.contrib-value em {
  margin-left: 2px;
  font-style: normal;
  font-size: 11px;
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
    padding: 8px 8px 12px;
  }

  .overview-grid {
    gap: 8px;
  }

  .hero {
    gap: 9px;
    padding: 12px 14px 13px;
  }

  .hero-copy {
    gap: 8px;
  }

  .hero-summary {
    font-size: 13px;
  }

  .task-list,
  .task-list.dense {
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
  }

  .task-row {
    grid-template-columns: minmax(0, auto) minmax(0, 1fr) 44px 30px;
    gap: 6px;
    min-height: 22px;
  }

  .task-project {
    font-size: 11px;
  }

  .task-name {
    font-size: 10px;
  }

  .task-bar {
    height: 2px;
  }

  .hero-project {
    font-size: 11.5px;
  }

  .hero-task {
    font-size: 13px;
  }

  .hero-empty {
    padding: 11px 14px;
  }

  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding: 0;
  }

  .metric {
    padding: 10px 12px;
  }

  .metric:nth-child(odd)::before {
    display: none;
  }

  .metric:nth-child(n + 3) {
    border-top: 1px solid rgba(255, 255, 255, 0.07);
  }

  .metric-value {
    font-size: 20px;
  }

  .contribution {
    padding: 11px 14px 12px;
  }

  .contrib-list {
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
  }

  .share,
  .trend {
    grid-column: span 12;
    padding: 11px 14px 12px;
  }

  .share-list {
    gap: 8px;
  }

  .share-track {
    height: 4px;
  }

  .trend-chart {
    min-height: 52px;
  }
}

@media (max-width: 480px) {
  .metric-value {
    font-size: 18px;
  }

  .metric {
    padding: 9px 10px;
  }

  .metric-label {
    font-size: 10.5px;
  }

  .card-head {
    margin-bottom: 8px;
  }
}
</style>