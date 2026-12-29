<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { CircleAlert } from "lucide-vue-next";
import EmptyState from "../components/EmptyState.vue";
import { useProjectsStore } from "../stores/projects";
import { useConnectionStore } from "../stores/connection";
import { CONNECTION_STATE } from "../types/boinc";
import type { ProjectContribution } from "../types/contribution";
import {
  computeContributions,
  formatContributionAmount,
  formatContributionExact,
  normalizeHost,
} from "../utils/contribution";
import { formatCreditParts } from "../utils/format";

const { t, locale } = useI18n();
const projectsStore = useProjectsStore();
const connection = useConnectionStore();

const connected = computed(
  () => connection.state === CONNECTION_STATE.CONNECTED,
);
const contributions = computed(() =>
  computeContributions(projectsStore.projects),
);
const expandedUrl = ref<string | null>(null);

function toggle(url: string) {
  expandedUrl.value = expandedUrl.value === url ? null : url;
}

function unitLabel(unitKey: string): string {
  return t(`contribution.units.${unitKey}`);
}

function badgeLabel(item: ProjectContribution): string {
  return item.fallback
    ? t("contribution.fallback")
    : t("contribution.approx");
}

function formulaText(item: ProjectContribution): string {
  if (item.fallback) return t("contribution.formula.fallback");
  const base = t("contribution.formula.tasks", {
    tasks: formatContributionExact(item.tasks, locale.value),
    factor: item.unitsPerTask,
    amount: formatContributionExact(item.amount, locale.value),
    unit: unitLabel(item.unitKey),
  });
  return item.approx
    ? `${base} · ${t("contribution.formula.approx")}`
    : base;
}

function creditText(credit: number): string {
  const parts = formatCreditParts(credit, locale.value);
  const amount = parts.unit ? `${parts.value} ${parts.unit}` : parts.value;
  return `${amount} BOINC`;
}

function sourceLabel(url: string): string {
  return normalizeHost(url) || url;
}

async function openSource(url: string) {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
</script>

<template>
  <div class="contribution-view">
    <p v-if="!connected" class="offline-note glass-soft">
      <CircleAlert :size="15" :stroke-width="1.7" />
      {{ t("contribution.offline") }}
    </p>

    <EmptyState
      v-if="contributions.length === 0"
      icon="microscope"
      :message="t('contribution.empty')"
    />

    <div v-else class="contribution-list">
      <article
        v-for="item in contributions"
        :key="item.projectUrl"
        class="contribution-card glass"
      >
        <header class="contribution-head">
          <div class="project-line">
            <h2 class="project-name">{{ item.projectName }}</h2>
            <span
              v-if="item.fallback || item.approx"
              class="rule-badge"
            >
              {{ badgeLabel(item) }}
            </span>
          </div>
          <span class="credit-value">{{ creditText(item.credit) }}</span>
        </header>

        <div class="amount-line">
          <span class="amount-value">
            {{ item.tasks > 0 ? formatContributionAmount(item.amount, locale) : "—" }}
          </span>
          <span class="amount-unit">{{ unitLabel(item.unitKey) }}</span>
        </div>

        <button
          type="button"
          class="basis-toggle"
          :aria-expanded="expandedUrl === item.projectUrl"
          @click="toggle(item.projectUrl)"
        >
          {{ expandedUrl === item.projectUrl ? t("contribution.hideBasis") : t("contribution.showBasis") }}
        </button>

        <dl
          v-if="expandedUrl === item.projectUrl"
          class="basis-panel"
        >
          <div class="basis-item">
            <dt>{{ t("contribution.basis.tasks") }}</dt>
            <dd>{{ formatContributionExact(item.tasks, locale) }}</dd>
          </div>
          <div class="basis-item">
            <dt>{{ t("contribution.basis.credit") }}</dt>
            <dd>{{ formatContributionExact(item.credit, locale) }}</dd>
          </div>
          <div class="basis-item basis-wide">
            <dt>{{ t("contribution.basis.formula") }}</dt>
            <dd>{{ formulaText(item) }}</dd>
          </div>
          <div class="basis-item basis-wide">
            <dt>{{ t("contribution.basis.source") }}</dt>
            <dd>
              <button
                type="button"
                class="source-link"
                @click="openSource(item.sourceUrl)"
              >
                {{ sourceLabel(item.sourceUrl) }}
              </button>
            </dd>
          </div>
          <div class="basis-item">
            <dt>{{ t("contribution.basis.verified") }}</dt>
            <dd>{{ item.verifiedAt }}</dd>
          </div>
        </dl>
      </article>
    </div>
  </div>
</template>

<style scoped>
.contribution-view {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px var(--space-lg) var(--space-lg);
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

.contribution-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
  align-content: start;
  align-items: start;
}

.contribution-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px 22px 18px;
}

.contribution-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.project-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.project-name {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.rule-badge {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  font-size: 10.5px;
  color: var(--color-text-tertiary);
}

.credit-value {
  flex-shrink: 0;
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}

.amount-line {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin: 15px 0 14px;
  min-width: 0;
}

.amount-value {
  font-size: 36px;
  font-weight: 600;
  line-height: 1.05;
  letter-spacing: -0.03em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}

.amount-unit {
  min-width: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.basis-toggle {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  font-size: 12px;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: color var(--transition-fast);
}

.basis-toggle:hover {
  color: var(--color-text-primary);
}

.basis-panel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 18px;
  margin: 14px 0 0;
  padding: 14px 0 0;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.basis-item {
  min-width: 0;
}

.basis-item.basis-wide {
  grid-column: 1 / -1;
}

.basis-item dt {
  margin-bottom: 3px;
  font-size: 10.5px;
  color: var(--color-text-tertiary);
}

.basis-item dd {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.5;
  word-break: break-word;
}

.source-link {
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  font-size: inherit;
  color: var(--color-text-primary);
  text-decoration: underline;
  text-decoration-color: rgba(255, 255, 255, 0.28);
  text-underline-offset: 3px;
  cursor: pointer;
}

@media (max-width: 899px) {
  .contribution-view {
    padding: 2px 12px 16px;
  }

  .contribution-list {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }

  .contribution-card {
    padding: 17px 18px 16px;
  }

  .amount-value {
    font-size: 32px;
  }
}
</style>
