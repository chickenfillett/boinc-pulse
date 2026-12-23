<script setup lang="ts">
import { RUN_MODE } from "../types/boinc";

defineProps<{
  current: number | null;
  ariaLabel: string;
}>();

const emit = defineEmits<{ (e: "select", value: number): void }>();

const modes: ReadonlyArray<{ value: number; labelKey: string; tooltipKey: string }> = [
  { value: RUN_MODE.ALWAYS, labelKey: "activity.alwaysLabel", tooltipKey: "activity.alwaysTooltip" },
  { value: RUN_MODE.AUTO, labelKey: "activity.autoLabel", tooltipKey: "activity.autoTooltip" },
  { value: RUN_MODE.NEVER, labelKey: "activity.suspendLabel", tooltipKey: "activity.suspendTooltip" },
];

function onClick(current: number | null, target: number) {
  if (current === target) return;
  emit("select", target);
}
</script>

<template>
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
</template>

<style scoped>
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
</style>
