<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { useDiskUsageStore } from "../stores/diskUsage";
import { useProjectsStore } from "../stores/projects";
import PageHeader from "../components/PageHeader.vue";
import EmptyState from "../components/EmptyState.vue";
import { CHART_PALETTE } from "../constants/chartColors";
import { canonicalProjectName } from "../utils/projectInfo";

const store = useDiskUsageStore();
const projectsStore = useProjectsStore();

const projectColors = CHART_PALETTE;

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function formatPercent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function getColor(index: number): string {
  return projectColors[index % projectColors.length];
}

const projectNameByUrl = computed(() => {
  const map = new Map<string, string>();
  for (const p of projectsStore.projects) {
    map.set(p.master_url, p.project_name);
  }
  return map;
});

function projectName(url: string): string {
  return canonicalProjectName(url, projectNameByUrl.value.get(url) ?? url);
}

/**
 * Generate SVG arc path for a doughnut segment.
 */
function doughnutPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number,
): string {
  // Clamp the arc to avoid full-circle issues
  const angle = Math.min(endAngle - startAngle, Math.PI * 2 - 0.001);
  const end = startAngle + angle;
  const largeArc = angle > Math.PI ? 1 : 0;

  const x1 = cx + outerR * Math.cos(startAngle);
  const y1 = cy + outerR * Math.sin(startAngle);
  const x2 = cx + outerR * Math.cos(end);
  const y2 = cy + outerR * Math.sin(end);
  const x3 = cx + innerR * Math.cos(end);
  const y3 = cy + innerR * Math.sin(end);
  const x4 = cx + innerR * Math.cos(startAngle);
  const y4 = cy + innerR * Math.sin(startAngle);

  return [
    `M ${x1} ${y1}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
    `L ${x3} ${y3}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4}`,
    "Z",
  ].join(" ");
}

const totalProjectUsage = computed(() => {
  return store.usage.projects.reduce((sum, p) => sum + p.disk_usage, 0);
});

const boincPieSegments = computed(() => {
  const total = totalProjectUsage.value;
  if (total <= 0) return [];

  return store.usage.projects.map((p, i) => ({
    label: projectName(p.master_url),
    value: p.disk_usage,
    fraction: p.disk_usage / total,
    color: getColor(i),
  }));
});

const boincDoughnutPaths = computed(() => {
  const cx = 120;
  const cy = 120;
  const outerR = 110;
  const innerR = 70;
  const paths: { d: string; color: string; label: string }[] = [];

  let currentAngle = -Math.PI / 2;

  for (const seg of boincPieSegments.value) {
    if (seg.fraction <= 0) continue;
    const sweepAngle = seg.fraction * Math.PI * 2;
    paths.push({
      d: doughnutPath(
        cx,
        cy,
        outerR,
        innerR,
        currentAngle,
        currentAngle + sweepAngle,
      ),
      color: seg.color,
      label: `${seg.label}: ${formatBytes(seg.value)}`,
    });
    currentAngle += sweepAngle;
  }

  return paths;
});

onMounted(() => {
  store.fetchDiskUsage();
});

onUnmounted(() => {
  store.stopPolling();
});
</script>

<template>
  <div class="disk-usage-view">
    <PageHeader />

    <p v-if="store.error" class="error-text">{{ store.error }}</p>

    <div v-if="store.loading && store.usage.d_total === 0" class="loading-text">
      {{ $t("disk.loading") }}
    </div>

    <EmptyState
      v-else-if="store.usage.d_total === 0 && !store.loading"
      icon="hardDrive"
      :message="$t('disk.empty')"
    />

    <template v-else>
      <div class="content-layout">
        <!-- BOINC Usage by Project (left on wide screens) -->
        <div class="breakdown-section">
          <h3 class="section-title">{{ $t("disk.boincByProject") }}</h3>
          <div class="boinc-chart-card">
            <svg
              role="img"
              :aria-label="$t('disk.chartLabel')"
              width="240"
              height="240"
              viewBox="0 0 240 240"
              class="doughnut-svg"
            >
              <path
                v-for="(seg, i) in boincDoughnutPaths"
                :key="i"
                :d="seg.d"
                :fill="seg.color"
                stroke="var(--color-bg)"
                stroke-width="2"
              >
                <title>{{ seg.label }}</title>
              </path>
              <text x="120" y="114" class="center-label" text-anchor="middle">
                {{ $t("disk.chartTotal") }}
              </text>
              <text x="120" y="134" class="center-value" text-anchor="middle">
                {{ formatBytes(totalProjectUsage) }}
              </text>
            </svg>

            <div class="legend">
              <div
                v-for="(seg, i) in boincPieSegments"
                :key="i"
                class="legend-item"
              >
                <span
                  class="legend-swatch"
                  :style="{ background: seg.color }"
                ></span>
                <span class="legend-label">{{ seg.label }}</span>
                <span class="legend-value">
                  {{ formatBytes(seg.value) }}
                  <span class="legend-pct"
                    >({{ formatPercent(seg.fraction) }})</span
                  >
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Summary Cards (right on wide screens) -->
        <div class="summary-cards">
          <div class="summary-card">
            <span class="summary-label">{{ $t("disk.totalDisk") }}</span>
            <span class="summary-value">{{
              formatBytes(store.usage.d_total)
            }}</span>
          </div>
          <div class="summary-card">
            <span class="summary-label">{{ $t("disk.boincUsage") }}</span>
            <span class="summary-value">{{
              formatBytes(totalProjectUsage)
            }}</span>
          </div>
          <div class="summary-card">
            <span class="summary-label">{{ $t("disk.freeSpace") }}</span>
            <span class="summary-value">{{
              formatBytes(store.usage.d_free)
            }}</span>
          </div>
          <div class="summary-card">
            <span class="summary-label">{{ $t("disk.allowed") }}</span>
            <span class="summary-value">{{
              formatBytes(store.usage.d_allowed)
            }}</span>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.disk-usage-view {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: auto;
  padding: 2px 2px 8px;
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

.content-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.doughnut-svg {
  flex-shrink: 0;
  max-width: 220px;
  width: 100%;
  height: auto;
}

.center-label {
  font-size: 11px;
  fill: var(--color-text-tertiary);
  font-weight: 500;
  letter-spacing: 0.06em;
}

.center-value {
  font-size: 22px;
  fill: var(--color-text-primary);
  font-weight: 300;
}

.legend {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 180px;
  flex: 1;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 10px;
}

.legend-swatch {
  width: 12px;
  height: 3px;
  border-radius: 2px;
  flex-shrink: 0;
  background: currentColor;
}

.legend-label {
  font-size: 12.5px;
  color: var(--color-text-secondary);
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.legend-value {
  font-size: 12.5px;
  color: var(--color-text-primary);
  font-weight: 500;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.summary-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.summary-card {
  border-radius: 22px;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  justify-content: center;
  min-height: 104px;
}

.summary-label {
  font: var(--font-label);
  color: var(--color-text-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.summary-value {
  font-size: 28px;
  font-weight: 300;
  line-height: 1.1;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.breakdown-section {
  border-radius: 24px;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.section-title {
  margin: 0 0 14px 0;
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--color-text-secondary);
}

.boinc-chart-card {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 26px;
  flex-wrap: wrap;
  flex: 1;
}

.legend-pct {
  color: var(--color-text-tertiary);
  font-weight: 400;
}

@media (max-width: 899px) {
  .content-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .summary-card {
    min-height: 88px;
    padding: 14px 16px;
    border-radius: 18px;
  }
  .summary-value {
    font-size: 22px;
  }
  .breakdown-section {
    border-radius: 20px;
    padding: 16px;
  }
}
</style>
