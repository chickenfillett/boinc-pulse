<script setup lang="ts">
import { computed } from "vue";
import { useClientStore } from "../stores/client";
import { getSuspendReasonText } from "../composables/useSuspendReasons";

const client = useClientStore();

const taskSuspendText = computed(() =>
  getSuspendReasonText(client.status.task_suspend_reason),
);

const gpuSuspendText = computed(() =>
  getSuspendReasonText(client.status.gpu_suspend_reason),
);

const hasContent = computed(() => !!taskSuspendText.value || !!gpuSuspendText.value);
</script>

<template>
  <div v-if="hasContent" class="status-bar" role="contentinfo">
    <span v-if="taskSuspendText" class="suspend-text">
      {{ $t("statusBar.tasksSuspended", { reason: taskSuspendText }) }}
    </span>
    <span v-if="gpuSuspendText" class="suspend-text">
      {{ $t("statusBar.gpuSuspended", { reason: gpuSuspendText }) }}
    </span>
  </div>
</template>

<style scoped>
/* Floating smoked-glass pill — sits above the bottom edge / tab bar. */
.status-bar {
  position: fixed;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(680px, calc(100vw - 32px));
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 7px 18px;
  border-radius: 999px;
  background: rgba(26, 26, 29, 0.82);
  -webkit-backdrop-filter: blur(20px) saturate(var(--glass-saturate));
  backdrop-filter: blur(20px) saturate(var(--glass-saturate));
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 16px 40px -18px rgba(0, 0, 0, 0.7);
  font-size: 11.5px;
  color: var(--color-warning-text);
  z-index: 25;
  white-space: nowrap;
  overflow: hidden;
}

.suspend-text {
  color: var(--color-warning-text);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (min-width: 900px) {
  .status-bar {
    left: calc(50% + (var(--sidebar-width) + 12px) / 2);
  }
}

@media (max-width: 899px) {
  .status-bar {
    bottom: calc(86px + env(safe-area-inset-bottom, 0px));
    font-size: 11px;
    padding: 6px 14px;
  }
}
</style>
