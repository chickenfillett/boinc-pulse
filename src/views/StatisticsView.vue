<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useStatisticsStore } from "../stores/statistics";
import { useProjectsStore } from "../stores/projects";
import { useHistoryStore } from "../stores/history";
import type { DailyStats, ProjectStatistics } from "../types/boinc";
import EmptyState from "../components/EmptyState.vue";
import StatisticsChart from "../components/StatisticsChart.vue";
import AppSelect from "../components/AppSelect.vue";
import { onKeyStroke } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { SERIES_COLORS } from "../constants/chartColors";
import { canonicalProjectName } from "../utils/projectInfo";
import { formatCreditParts } from "../utils/format";

const { t, locale } = useI18n();
const store = useStatisticsStore();
const projectsStore = useProjectsStore();
const historyStore = useHistoryStore();

/** 两种视图：单项目 / 全部项目合并。 */
type ViewMode = "single" | "all";
/** 时间区间，由父级持有，两张图共用，保证切换同步。 */
type RangeKey = "7" | "30" | "all";

const viewMode = ref<ViewMode>("single");
const range = ref<RangeKey>("30");
const selectedProjectUrl = ref("");
const pickerOpen = ref(false);

const RANGE_LABELS: { key: RangeKey; labelKey: string }[] = [
  { key: "7", labelKey: "statistics.range.week" },
  { key: "30", labelKey: "statistics.range.month" },
  { key: "all", labelKey: "statistics.range.all" },
];

const actorColors = SERIES_COLORS;
const enabledActors = ref<Set<string>>(new Set(["user", "host"]));

function toggleActor(actor: string) {
  const next = new Set(enabledActors.value);
  if (next.has(actor)) {
    if (next.size > 1) next.delete(actor);
  } else {
    next.add(actor);
  }
  enabledActors.value = next;
}

function hasRecentActivity(stats: DailyStats[]): boolean {
  if (stats.length === 0) return false;
  if (stats.length === 1) return true;
  const first = stats[0];
  const last = stats[stats.length - 1];
  return (
    last.user_total_credit > first.user_total_credit ||
    last.host_total_credit > first.host_total_credit
  );
}

const enabledTotalSeries = computed(() => {
  const set = new Set<string>();
  if (enabledActors.value.has("user")) set.add("user_total_credit");
  if (enabledActors.value.has("host")) set.add("host_total_credit");
  return set;
});

const enabledAvgSeries = computed(() => {
  const set = new Set<string>();
  if (enabledActors.value.has("user")) set.add("user_expavg_credit");
  if (enabledActors.value.has("host")) set.add("host_expavg_credit");
  return set;
});

function projectLabel(masterUrl: string): string {
  const project = projectsStore.projects.find(
    (proj) => proj.master_url === masterUrl,
  );
  return canonicalProjectName(masterUrl, project?.project_name || masterUrl);
}

function localDayToUnix(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return 0;
  return new Date(y, m - 1, d).getTime() / 1000;
}

/** 本地 SQLite 历史，转换成与 BOINC 服务端统计一致的 DailyStats 结构。 */
const localProjectStats = computed<ProjectStatistics[]>(() =>
  historyStore.projects
    .filter((p) => p.daily.length > 0)
    .map((p) => ({
      master_url: p.project_url,
      daily_statistics: p.daily
        .map((d) => ({
          day: localDayToUnix(d.day),
          user_total_credit: d.total_credit_end,
          user_expavg_credit: d.user_expavg_credit,
          host_total_credit: d.host_credit_end,
          host_expavg_credit: d.host_expavg_credit,
        }))
        .filter((d) => d.day > 0)
        .sort((a, b) => a.day - b.day),
    }))
    .filter((p) => p.daily_statistics.length > 0),
);

const localDayCount = computed(
  () => new Set((historyStore.overview?.days ?? []).map((d) => d.day)).size,
);

const usingLocalHistory = computed(
  () => localDayCount.value >= 2 && localProjectStats.value.length > 0,
);

/** RPC 历史优先；RPC 无数据时自动回退到本地 SQLite 历史。 */
const sourceStats = computed<ProjectStatistics[]>(() => {
  if (store.projectStats.length > 0) return store.projectStats;
  if (usingLocalHistory.value) return localProjectStats.value;
  return [];
});

const projectOptions = computed(() => {
  const active = sourceStats.value.filter((p) =>
    hasRecentActivity(p.daily_statistics),
  );
  const list = active.length > 0 ? active : sourceStats.value;
  return list.map((p) => ({
    value: p.master_url,
    label: projectLabel(p.master_url),
  }));
});

// 保持选中项目始终有效，避免在 computed 内写 ref。
watch(
  projectOptions,
  (options) => {
    if (options.length === 0) {
      selectedProjectUrl.value = "";
    } else if (!options.some((o) => o.value === selectedProjectUrl.value)) {
      selectedProjectUrl.value = options[0].value;
    }
  },
  { immediate: true },
);

const activeProject = computed(() =>
  sourceStats.value.find((p) => p.master_url === selectedProjectUrl.value),
);

function mergeAllProjects(): DailyStats[] {
  const dayMap = new Map<number, DailyStats>();
  for (const project of sourceStats.value) {
    for (const ds of project.daily_statistics) {
      const existing = dayMap.get(ds.day);
      if (existing) {
        existing.user_total_credit += ds.user_total_credit;
        existing.user_expavg_credit += ds.user_expavg_credit;
        existing.host_total_credit += ds.host_total_credit;
        existing.host_expavg_credit += ds.host_expavg_credit;
      } else {
        dayMap.set(ds.day, { ...ds });
      }
    }
  }
  return Array.from(dayMap.values()).sort((a, b) => a.day - b.day);
}

const chartData = computed<DailyStats[]>(() => {
  if (sourceStats.value.length === 0) return [];
  if (viewMode.value === "single") {
    return activeProject.value?.daily_statistics ?? [];
  }
  return mergeAllProjects();
});

/** 实际用于区间汇总的数据：曲线为空时退回项目实时积分。 */
const summaryRows = computed<DailyStats[]>(() =>
  chartData.value.length > 0
    ? chartData.value
    : sourceStats.value.flatMap((p) => p.daily_statistics),
);

const rangeGain = computed(() => {
  const rows = summaryRows.value;
  if (rows.length < 2) {
    return projectRows.value.reduce((sum, r) => sum + r.total, 0);
  }
  const first = rows[0];
  const last = rows[rows.length - 1];
  return Math.max(0, last.user_total_credit - first.user_total_credit);
});

const rangeAvg = computed(() => {
  const rows = chartData.value;
  if (rows.length < 2) {
    return projectsStore.projects.reduce(
      (sum, p) => sum + (p.user_expavg_credit ?? 0),
      0,
    );
  }
  return rangeGain.value / (rows.length - 1);
});

/** 项目实时积分明细：只要已连接 BOINC 就一定有内容，保证统计页绝不空白。 */
const projectRows = computed(() =>
  [...projectsStore.projects]
    .sort((a, b) => (b.user_total_credit ?? 0) - (a.user_total_credit ?? 0))
    .map((p) => ({
      url: p.master_url,
      name: projectLabel(p.master_url),
      total: p.user_total_credit ?? 0,
      host: p.host_total_credit ?? 0,
      expavg: p.user_expavg_credit ?? 0,
      tasks: p.njobs_success ?? 0,
    })),
);

const hasData = computed(
  () =>
    projectRows.value.length > 0 ||
    sourceStats.value.length > 0 ||
    (historyStore.overview?.total_days ?? 0) > 0,
);

const isInitialLoading = computed(
  () =>
    !hasData.value &&
    (store.loading || historyStore.loading || !historyStore.loaded),
);

const history = computed(() => historyStore.overview);

function refresh() {
  store.fetchStatistics();
  void historyStore.fetchAll(0);
  void projectsStore.fetchProjects();
}

onMounted(refresh);

// Keyboard shortcuts
function isTypingInInput(e: KeyboardEvent): boolean {
  const tag = (e.target as HTMLElement)?.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    pickerOpen.value
  );
}

const viewModes: ViewMode[] = ["single", "all"];

onKeyStroke(["1", "2"], (e) => {
  if (isTypingInInput(e)) return;
  e.preventDefault();
  viewMode.value = viewModes[Number(e.key) - 1];
});

onKeyStroke("u", (e) => {
  if (isTypingInInput(e)) return;
  if (e.repeat) return;
  toggleActor("user");
});

onKeyStroke("h", (e) => {
  if (isTypingInInput(e)) return;
  if (e.repeat) return;
  toggleActor("host");
});
</script>

<template>
  <div class="statistics-view">
    <div v-if="isInitialLoading" class="state-line">
      {{ $t("statistics.loading") }}
    </div>

    <EmptyState
      v-else-if="!hasData"
      icon="chart"
      :message="$t('statistics.empty')"
    />

    <template v-else>
      <!-- 两行紧凑控件：第一行模式与区间，第二行项目与序列 -->
      <div class="controls-bar">
        <div class="control-row">
          <div class="segmented-control">
            <button
              :class="['segment', { active: viewMode === 'single' }]"
              @click="viewMode = 'single'"
            >
              {{ $t("statistics.singleProject") }}
            </button>
            <button
              :class="['segment', { active: viewMode === 'all' }]"
              @click="viewMode = 'all'"
            >
              {{ $t("statistics.allProjects") }}
            </button>
          </div>
          <div class="range-bar">
            <button
              v-for="opt in RANGE_LABELS"
              :key="opt.key"
              :class="['segment', { active: range === opt.key }]"
              @click="range = opt.key"
            >
              {{ t(opt.labelKey) }}
            </button>
          </div>
        </div>

        <div class="control-row">
          <AppSelect
            v-if="viewMode === 'single'"
            v-model="selectedProjectUrl"
            :options="projectOptions"
            :placeholder="$t('statistics.selectProject')"
            @open="pickerOpen = true"
            @close="pickerOpen = false"
          />
          <div v-else class="row-label">{{ $t("statistics.allProjects") }}</div>
          <div class="series-toggles">
            <button
              type="button"
              :class="['series-btn', { off: !enabledActors.has('user') }]"
              @click="toggleActor('user')"
            >
              <span
                class="series-swatch"
                :style="{ background: actorColors.user }"
              ></span>
              {{ $t("statistics.user") }}
            </button>
            <button
              type="button"
              :class="['series-btn', { off: !enabledActors.has('host') }]"
              @click="toggleActor('host')"
            >
              <span
                class="series-swatch"
                :style="{ background: actorColors.host }"
              ></span>
              {{ $t("statistics.host") }}
            </button>
          </div>
        </div>
      </div>

      <!-- 核心汇总：始终有真实数值 -->
      <div class="stats-strip glass">
        <div class="strip-stat">
          <span>{{ $t("statistics.strip.gain") }}</span>
          <strong>
            {{ formatCreditParts(rangeGain, locale).value }}<em>{{ formatCreditParts(rangeGain, locale).unit }}</em>
          </strong>
        </div>
        <div class="strip-stat">
          <span>{{ $t("statistics.strip.avg") }}</span>
          <strong>
            {{ formatCreditParts(rangeAvg, locale).value }}<em>{{ formatCreditParts(rangeAvg, locale).unit }}</em>
          </strong>
        </div>
        <div class="strip-stat">
          <span>{{ $t("statistics.strip.projects") }}</span>
          <strong>{{ projectRows.length || projectOptions.length }}</strong>
        </div>
      </div>

      <p v-if="store.error || historyStore.error" class="error-line">
        <span>{{ store.error || historyStore.error }}</span>
        <button type="button" @click="refresh">{{ $t("common.retry") }}</button>
      </p>

      <!-- 主图：有历史曲线时展示；无曲线时不留空白，下方明细继续展示 -->
      <StatisticsChart
        v-if="chartData.length > 0"
        :data="chartData"
        :title="$t('statistics.totalCredit')"
        :enabled-series="enabledTotalSeries"
        :range="range"
        mode="delta"
      />

      <!-- 项目积分明细：点击一行即可切换单项目视图 -->
      <section v-if="projectRows.length > 0" class="project-detail glass">
        <header class="detail-head">
          <span>{{ $t("statistics.detail.title") }}</span>
          <span>{{ $t("statistics.detail.tasks") }}</span>
        </header>
        <ul class="detail-list">
          <li
            v-for="row in projectRows"
            :key="row.url"
            class="detail-row"
            :class="{ selected: viewMode === 'single' && row.url === selectedProjectUrl }"
            @click="
              selectedProjectUrl = row.url;
              viewMode = 'single';
            "
          >
            <span class="detail-name" :title="row.name">{{ row.name }}</span>
            <span class="detail-total">
              {{ formatCreditParts(row.total, locale).value }}<em>{{ formatCreditParts(row.total, locale).unit }}</em>
            </span>
            <span class="detail-tasks">{{ row.tasks.toLocaleString(locale) }}</span>
          </li>
        </ul>
      </section>

      <!-- 第二张图放在明细之后，仅数据充足时显示，避免挤占首屏 -->
      <StatisticsChart
        v-if="chartData.length >= 3"
        :data="chartData"
        :title="$t('statistics.avgCredit')"
        :enabled-series="enabledAvgSeries"
        :range="range"
        mode="line"
      />

      <!-- 本地历史摘要：紧凑两列，置于末尾 -->
      <section v-if="history && history.total_days > 0" class="history-summary glass">
        <header class="history-summary-head">
          <span>{{ $t("statistics.history.title") }}</span>
        </header>
        <div class="history-summary-grid">
          <div class="history-stat">
            <span>{{ $t("statistics.history.recordedDays") }}</span>
            <strong>{{ history.total_days }}</strong>
          </div>
          <div class="history-stat">
            <span>{{ $t("statistics.history.totalGained") }}</span>
            <strong>
              {{ formatCreditParts(history.total_gained, locale).value }}<em>{{ formatCreditParts(history.total_gained, locale).unit }}</em>
            </strong>
          </div>
          <div class="history-stat">
            <span>{{ $t("statistics.history.avgDaily") }}</span>
            <strong>
              {{ formatCreditParts(history.avg_daily, locale).value }}<em>{{ formatCreditParts(history.avg_daily, locale).unit }}</em>
            </strong>
          </div>
          <div class="history-stat">
            <span>{{ $t("statistics.history.completed") }}</span>
            <strong>{{ history.tasks_completed }}</strong>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.statistics-view {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: auto;
  padding: 0 var(--space-lg) var(--space-lg);
}

.state-line {
  padding: 20px 4px;
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.error-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0 0 8px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  font-size: 11px;
  color: var(--color-text-secondary);
}

.error-line button {
  flex: none;
  border: none;
  background: none;
  color: var(--color-accent);
  font-size: 11px;
  cursor: pointer;
}

.controls-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
  margin-bottom: 8px;
}

.control-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.controls-bar :deep(.app-select) {
  flex: 1 1 auto;
  min-width: 0;
}

.row-label {
  flex: 1 1 auto;
  font-size: 11px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.segmented-control,
.range-bar {
  display: inline-flex;
  flex: none;
  background: var(--color-bg-tertiary);
  border-radius: var(--radius-md);
  padding: 2px;
}

.range-bar {
  margin-left: auto;
}

.segment {
  padding: 5px 10px;
  border: none;
  background: transparent;
  font-size: 11px;
  color: var(--color-text-secondary);
  cursor: pointer;
  border-radius: var(--radius-sm);
  font-weight: 500;
  white-space: nowrap;
}

.segment.active {
  background: var(--color-bg);
  color: var(--color-text-primary);
}

.series-toggles {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
}

.series-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border: none;
  background: none;
  font-size: 11px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.series-btn.off {
  opacity: 0.4;
}

.series-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2px;
}

.stats-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: 14px;
}

.strip-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.strip-stat span {
  font-size: 10.5px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
}

.strip-stat strong {
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  white-space: nowrap;
}

.strip-stat em {
  margin-left: 2px;
  font-size: 10px;
  font-style: normal;
  font-weight: 500;
  color: var(--color-text-secondary);
}

.project-detail {
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: 14px;
}

.detail-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--color-text-tertiary);
}

.detail-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.detail-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 52px;
  align-items: center;
  gap: 8px;
  min-height: 26px;
  padding: 0 4px;
  border-radius: 6px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.detail-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

.detail-row.selected {
  background: rgba(34, 211, 238, 0.08);
}

.detail-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-secondary);
}

.detail-total {
  color: var(--color-text-primary);
  font-weight: 600;
  white-space: nowrap;
}

.detail-total em {
  margin-left: 2px;
  font-size: 10px;
  font-style: normal;
  font-weight: 500;
  color: var(--color-text-tertiary);
}

.detail-tasks {
  text-align: right;
  color: var(--color-text-tertiary);
}

.history-summary {
  padding: 10px 12px;
  border-radius: 14px;
}

.history-summary-head {
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--color-text-tertiary);
}

.history-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 10px;
}

.history-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.history-stat span {
  font-size: 10.5px;
  color: var(--color-text-tertiary);
}

.history-stat strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.history-stat em {
  margin-left: 2px;
  font-style: normal;
  font-size: 10px;
  font-weight: 500;
  color: var(--color-text-secondary);
}

@media (min-width: 900px) {
  .statistics-view {
    padding: 0 var(--space-lg) var(--space-lg);
  }

  .history-summary-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .strip-stat strong {
    font-size: 18px;
  }

  .segment {
    padding: 6px 12px;
    font-size: 12px;
  }
}
</style>
