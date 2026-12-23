<script setup lang="ts">
import { computed } from "vue";
import { RUN_MODE } from "../types/boinc";

const props = defineProps<{
  current: number | null;
  ariaLabel: string;
}>();

const emit = defineEmits<{ (e: "select", value: number): void }>();

const modes: ReadonlyArray<{ value: number; labelKey: string; tooltipKey: string }> = [
  { value: RUN_MODE.ALWAYS, labelKey: "activity.alwaysLabel", tooltipKey: "activity.alwaysTooltip" },
  { value: RUN_MODE.AUTO, labelKey: "activity.autoLabel", tooltipKey: "activity.autoTooltip" },
];

const isSuspended = computed(() => props.current === RUN_MODE.NEVER);

function onClick(current: number | null, target: number) {
  if (current === target) return;
  emit("select", target);
}

function onPauseToggle() {
  // A single familiar control: pause when active, resume to Auto when paused.
  emit("select", isSuspended.value ? RUN_MODE.AUTO : RUN_MODE.NEVER);
}
</script>

<template>
  <div class="run-mode">
    <div class="segmented" role="radiogroup" :aria-label="ariaLabel">
      <button
        v-for="m in modes"
        :key="m.value"
        type="button"
        role="radio"
        :aria-checked="current === m.value"
        :aria-label="$t(m.tooltipKey)"
        :title="$t(m.tooltipKey)"
        :class="['segment', { active: current === m.value }]"
        :data-mode="m.value"
        @click="onClick(current, m.value)"
      >
        <span class="segment-label">{{ $t(m.labelKey) }}</span>
      </button>
    </div>
    <button
      type="button"
      class="pause-toggle"
      :class="{ active: isSuspended }"
      :aria-label="
        $t(isSuspended ? 'activity.resumeTooltip' : 'activity.suspendTooltip')
      "
      :title="$t(isSuspended ? 'activity.resumeTooltip' : 'activity.suspendTooltip')"
      :aria-pressed="isSuspended"
      :data-mode="RUN_MODE.NEVER"
      data-testid="pause-toggle"
      @click="onPauseToggle"
    >
      <svg
        v-if="isSuspended"
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden="true"
      >
        <path
          d="M6.5 4.4c0-.77.84-1.25 1.5-.86l8.2 4.6a1 1 0 0 1 0 1.72l-8.2 4.6c-.66.39-1.5-.09-1.5-.86V4.4Z"
        />
      </svg>
      <svg v-else viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <rect x="5" y="4" width="3.5" height="12" rx="1.2" />
        <rect x="11.5" y="4" width="3.5" height="12" rx="1.2" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
.run-mode {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 4px;
}

.segmented {
  display: flex;
  flex: 1;
  gap: 2px;
  padding: 2px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.055);
  box-shadow: inset 0 1px 2px rgba(2, 6, 16, 0.25);
}

.segment {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 3px 5px;
  background: transparent;
  font-family: inherit;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  border: none;
  border-radius: 999px;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.segment:hover:not(.active) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--color-text-primary);
}

.segment.active {
  background: rgba(255, 255, 255, 0.18);
  color: var(--color-text-primary);
  cursor: default;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.segment:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.segment-label {
  pointer-events: none;
}

.pause-toggle {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.055);
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition:
    background-color var(--transition-fast),
    color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.pause-toggle:hover:not(.active) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--color-text-primary);
}

.pause-toggle.active {
  background: rgba(255, 255, 255, 0.18);
  color: var(--color-text-primary);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.pause-toggle:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.pause-toggle svg {
  width: 13px;
  height: 13px;
}
</style>
