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

/** Mix a #rrggbb colour toward white (amount > 0) or black (amount < 0). */
function shadeColor(hex: string, amount: number): string {
  const value = hex.replace("#", "");
  const base =
    value.length === 3
      ? value
          .split("")
          .map((c) => c + c)
          .join("")
      : value;
  const n = Number.parseInt(base, 16);
  const target = amount > 0 ? 255 : 0;
  const t = Math.min(1, Math.abs(amount));
  const mix = (channel: number) =>
    Math.round(channel + (target - channel) * t)
      .toString(16)
      .padStart(2, "0");
  return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

const RING_INNER_RADIUS = 67;
const RING_OUTER_RADIUS = 105;
// A small corner radius keeps segments looking like rounded rectangular arcs,
// rather than turning small slices into capsule-like "sausages".
const RING_CORNER_RADIUS = 4.5;

function polarPoint(
  cx: number,
  cy: number,
  radius: number,
  angle: number,
): [number, number] {
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
}

function point([x, y]: [number, number]): string {
  return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

/** Filled annular sector with softly rounded corners of a fixed small radius. */
function roundedSectorPath(
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  sweep: number,
  cornerRadius: number,
): string {
  const endAngle = startAngle + sweep;
  const thickness = outerRadius - innerRadius;
  // Tangent distance for each corner; clamp so tiny slices stay valid and keep
  // a small rounded-rectangle end instead of collapsing into a semicircle.
  const t = Math.max(
    0.01,
    Math.min(
      cornerRadius,
      thickness * 0.45,
      outerRadius * sweep * 0.4,
      innerRadius * sweep * 0.4,
    ),
  );

  const outerSweep = Math.max(sweep - (2 * t) / outerRadius, 0.0001);
  const innerSweep = Math.max(sweep - (2 * t) / innerRadius, 0.0001);
  const outerLarge = outerSweep > Math.PI ? 1 : 0;
  const innerLarge = innerSweep > Math.PI ? 1 : 0;

  const outerStart = polarPoint(cx, cy, outerRadius, startAngle + t / outerRadius);
  const outerEnd = polarPoint(cx, cy, outerRadius, endAngle - t / outerRadius);
  const innerEnd = polarPoint(cx, cy, innerRadius, endAngle - t / innerRadius);
  const innerStart = polarPoint(cx, cy, innerRadius, startAngle + t / innerRadius);
  const outerCornerStart = polarPoint(cx, cy, outerRadius, startAngle);
  const outerCornerEnd = polarPoint(cx, cy, outerRadius, endAngle);
  const innerCornerStart = polarPoint(cx, cy, innerRadius, startAngle);
  const radialInnerStart = polarPoint(cx, cy, innerRadius + t, startAngle);
  const radialOuterStart = polarPoint(cx, cy, outerRadius - t, startAngle);

  return [
    `M ${point(outerStart)}`,
    `A ${outerRadius} ${outerRadius} 0 ${outerLarge} 1 ${point(outerEnd)}`,
    `Q ${point(outerCornerEnd)} ${point(innerEnd)}`,
    `A ${innerRadius} ${innerRadius} 0 ${innerLarge} 0 ${point(innerStart)}`,
    `Q ${point(innerCornerStart)} ${point(radialInnerStart)}`,
    `L ${point(radialOuterStart)}`,
    `Q ${point(outerCornerStart)} ${point(outerStart)}`,
    "Z",
  ].join(" ");
}

/** Single-project full ring rendered as a filled even-odd annulus. */
function fullRingPath(cx: number, cy: number, innerRadius: number, outerRadius: number): string {
  return [
    `M ${cx} ${cy - outerRadius}`,
    `A ${outerRadius} ${outerRadius} 0 1 1 ${cx} ${cy + outerRadius}`,
    `A ${outerRadius} ${outerRadius} 0 1 1 ${cx} ${cy - outerRadius}`,
    "Z",
    `M ${cx} ${cy - innerRadius}`,
    `A ${innerRadius} ${innerRadius} 0 1 0 ${cx} ${cy + innerRadius}`,
    `A ${innerRadius} ${innerRadius} 0 1 0 ${cx} ${cy - innerRadius}`,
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
  const segments = boincPieSegments.value.filter((seg) => seg.fraction > 0);
  const single = segments.length === 1;
  const paths: {
    d: string;
    color: string;
    light: string;
    dark: string;
    label: string;
  }[] = [];

  let currentAngle = -Math.PI / 2;
  for (const seg of segments) {
    const sweepAngle = seg.fraction * Math.PI * 2;
    // Adaptive gap: normal segments keep the airy separation, while very small
    // slices keep most of their arc instead of being swallowed by the gap.
    const gap = single ? 0 : Math.min(0.06, sweepAngle * 0.18);
    const start = currentAngle + gap / 2;
    const sweep = Math.max(sweepAngle - gap, 0.001);
    paths.push({
      d: single
        ? fullRingPath(cx, cy, RING_INNER_RADIUS, RING_OUTER_RADIUS)
        : roundedSectorPath(
            cx,
            cy,
            RING_INNER_RADIUS,
            RING_OUTER_RADIUS,
            start,
            sweep,
            RING_CORNER_RADIUS,
          ),
      color: seg.color,
      light: shadeColor(seg.color, 0.32),
      dark: shadeColor(seg.color, -0.3),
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
              <defs>
                <linearGradient
                  v-for="(seg, i) in boincDoughnutPaths"
                  :id="`disk-seg-${i}`"
                  :key="`grad-${i}`"
                  x1="0%"
                  y1="0%"
                  x2="82%"
                  y2="100%"
                >
                  <stop offset="0%" :stop-color="seg.light" />
                  <stop offset="52%" :stop-color="seg.color" />
                  <stop offset="100%" :stop-color="seg.dark" />
                </linearGradient>
                <radialGradient id="disk-center-glass" cx="50%" cy="38%" r="70%">
                  <stop offset="0%" stop-color="rgba(255,255,255,0.11)" />
                  <stop offset="70%" stop-color="rgba(255,255,255,0.035)" />
                  <stop offset="100%" stop-color="rgba(255,255,255,0)" />
                </radialGradient>
              </defs>
              <!-- Soft frosted track behind the rounded arcs. -->
              <circle
                cx="120"
                cy="120"
                r="86"
                fill="none"
                stroke="rgba(255,255,255,0.065)"
                stroke-width="38"
              />
              <circle cx="120" cy="120" r="60" fill="url(#disk-center-glass)" />
              <path
                v-for="(seg, i) in boincDoughnutPaths"
                :key="i"
                :d="seg.d"
                class="doughnut-segment"
                fill-rule="evenodd"
                :fill="`url(#disk-seg-${i})`"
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
  overflow: visible;
  filter: drop-shadow(0 14px 24px rgba(0, 0, 0, 0.32));
}

.doughnut-segment {
  stroke: none;
  transition: opacity 0.2s ease;
}

.doughnut-segment:hover {
  opacity: 0.88;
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
  width: 14px;
  height: 5px;
  border-radius: 999px;
  flex-shrink: 0;
  background: currentColor;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35);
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
