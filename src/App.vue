<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, provide } from "vue";
import { onKeyStroke, useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { invoke } from "./lib/typedInvoke";
import { useRoute, useRouter } from "vue-router";
import { useConnectionStore } from "./stores/connection";
import { CONNECTION_STATE } from "./types/boinc";
import ActivityControls from "./components/ActivityControls.vue";
import PreferencesDialog from "./components/PreferencesDialog.vue";
import AboutDialog from "./components/AboutDialog.vue";
import StatusBar from "./components/StatusBar.vue";
import SelectComputerDialog from "./components/SelectComputerDialog.vue";
import ExitConfirmDialog from "./components/ExitConfirmDialog.vue";
import ToastContainer from "./components/ToastContainer.vue";
import UpdateBanner from "./components/UpdateBanner.vue";
import ProjectAttachWizard from "./components/ProjectAttachWizard.vue";
import AccountManagerWizard from "./components/AccountManagerWizard.vue";
import Tooltip from "./components/Tooltip.vue";
import { useWindowState } from "./composables/useWindowState";
import { useUpdateCheck } from "./composables/useUpdateCheck";
import { getOS, defaultDataDir } from "./composables/usePlatform";
import { notifyConnectionLost } from "./composables/useNotifications";
import { useTasksStore } from "./stores/tasks";
import { useProjectsStore } from "./stores/projects";
import { useTransfersStore } from "./stores/transfers";
import { useClientStore } from "./stores/client";
import { getSuspendReasonText } from "./composables/useSuspendReasons";
import { useStatisticsStore } from "./stores/statistics";
import { useMessagesStore } from "./stores/messages";
import { useNoticesStore } from "./stores/notices";
import { useDiskUsageStore } from "./stores/diskUsage";
import { useWorkunitAppsStore } from "./stores/workunitApps";
import { usePreferencesStore } from "./stores/preferences";
import { useManagerSettingsStore } from "./stores/managerSettings";
import { useToastStore } from "./stores/toast";
import OnboardingTakeoverDialog from "./components/OnboardingTakeoverDialog.vue";
import BoincInstallDialog from "./components/BoincInstallDialog.vue";
import type { ManagerAutostartInfo, BoincInstallOptions } from "./types/boinc";
import {
  setRunMode,
  setGpuMode,
  shutdownClient,
  disconnect,
  startBoincClient,
} from "./composables/useRpc";
import { NAV_ICONS } from "./components/icons/emptyIcons";

const navIconFor = (name: string) => NAV_ICONS[name] ?? NAV_ICONS.grid;

const { t, locale } = useI18n();
const connection = useConnectionStore();
const route = useRoute();
const router = useRouter();
const tasksStore = useTasksStore();
const projectsStore = useProjectsStore();
const transfersStore = useTransfersStore();
const clientStore = useClientStore();
const statisticsStore = useStatisticsStore();
const messagesStore = useMessagesStore();
const noticesStore = useNoticesStore();
const diskUsageStore = useDiskUsageStore();
const workunitAppsStore = useWorkunitAppsStore();
const preferencesStore = usePreferencesStore();
const managerSettingsStore = useManagerSettingsStore(); // Initialize early to apply theme before ConnectView renders
const toastStore = useToastStore();
const showPreferences = ref(false);
const showAbout = ref(false);
const showSelectComputer = ref(false);
const showAttachWizard = ref(false);
const showAcctMgr = ref(false);
provide("openAttachWizard", () => { showAttachWizard.value = true; });
provide("openAcctMgr", () => { showAcctMgr.value = true; });
const prefsInitialTab = ref<"computing" | "manager">("computing");
const showExitConfirm = ref(false);
const initializing = ref(true);
const loadingStatus = ref(t("app.loading.connectingLocal"));
const sidebarOpen = ref(false);
const showMoreSheet = ref(false);
const collapsedGroups = ref<string[]>([]);

/** Bottom tab bar is the primary navigation in the 460px window. */
const moreSheetItems = computed(() => [
  { path: "/notices", label: t("sidebar.notices"), icon: "bell" },
  { path: "/host", label: t("sidebar.hostInfo"), icon: "monitor" },
  { path: "/disk", label: t("sidebar.diskUsage"), icon: "disk" },
  { path: "/transfers", label: t("sidebar.transfers"), icon: "transfer" },
  { path: "/event-log", label: t("sidebar.eventLog"), icon: "message" },
]);

function goFromSheet(path: string) {
  showMoreSheet.value = false;
  router.push(path);
}

function openPreferences(tab: "computing" | "manager" = "computing") {
  showMoreSheet.value = false;
  prefsInitialTab.value = tab;
  showPreferences.value = true;
}

function isCollapsed(key: string): boolean {
  return collapsedGroups.value.includes(key);
}

function toggleCollapsed(key: string) {
  if (isCollapsed(key)) {
    collapsedGroups.value = collapsedGroups.value.filter((l) => l !== key);
  } else {
    collapsedGroups.value = [...collapsedGroups.value, key];
  }
}
const hasSidebar = computed(
  () =>
    connection.state === CONNECTION_STATE.CONNECTED ||
    connection.state === CONNECTION_STATE.RECONNECTING,
);

const hasStatusBar = computed(() => {
  const client = useClientStore();
  return !!(
    getSuspendReasonText(client.status.task_suspend_reason) ||
    getSuspendReasonText(client.status.gpu_suspend_reason)
  );
});

const statusDotClass = computed(() => {
  const state = connection.state;
  if (state === CONNECTION_STATE.CONNECTED) return "status-dot-connected";
  if (state === CONNECTION_STATE.RECONNECTING) return "status-dot-reconnecting";
  if (
    state === CONNECTION_STATE.AUTH_ERROR ||
    (typeof state === "object" && "Error" in state)
  )
    return "status-dot-error";
  return "status-dot-disconnected";
});

const statusText = computed(() => {
  const state = connection.state;
  if (state === CONNECTION_STATE.CONNECTED) return t("statusBar.connected");
  if (state === CONNECTION_STATE.RECONNECTING)
    return t("statusBar.reconnecting", {
      attempt: connection.reconnectAttempt,
      max: connection.maxReconnectAttempts,
    });
  if (state === CONNECTION_STATE.CONNECTING) return t("statusBar.connecting");
  if (state === CONNECTION_STATE.AUTH_ERROR) return t("statusBar.authError");
  if (state === CONNECTION_STATE.DISCONNECTED)
    return t("statusBar.disconnected");
  if (typeof state === "object" && "Error" in state)
    return t("statusBar.error");
  return t("statusBar.disconnected");
});
let autoConnectCancelled = false;

useWindowState();
const {
  updateAvailable,
  dismissed,
  updateOnExit,
  downloaded,
  downloading,
  checkForUpdates: doUpdateCheck,
} = useUpdateCheck();

// ── Auto-connect to local BOINC client on startup ───────────────

function startAllPolling() {
  messagesStore.resetSessionState();
  noticesStore.resetSessionState();
  tasksStore.startPolling();
  projectsStore.startPolling();
  transfersStore.startPolling();
  clientStore.startPolling();
  statisticsStore.startPolling();
  messagesStore.startPolling();
  noticesStore.startPolling();
  diskUsageStore.startPolling();
  workunitAppsStore.startPolling();
  preferencesStore.prefetchPreferences();
}

async function autoConnect() {
  const dataDir = defaultDataDir(await getOS());
  loadingStatus.value = t("app.loading.connectingLocal");
  await connection.connectToLocal(dataDir);

  // If connection failed with a non-auth error, try auto-starting BOINC
  if (
    connection.state !== CONNECTION_STATE.CONNECTED &&
    connection.state !== CONNECTION_STATE.AUTH_ERROR
  ) {
    loadingStatus.value = t("app.loading.startingBoinc");
    try {
      await startBoincClient(dataDir);
      loadingStatus.value = t("app.loading.boincStarted");
      await connection.connectToLocal(dataDir);
    } catch {
      // BOINC not installed or failed to start — fall back to ConnectView
    }
  }

  if (autoConnectCancelled) return;

  if (connection.state === CONNECTION_STATE.CONNECTED) {
    startAllPolling();
    router.push("/");
    // Flip out of the loading screen BEFORE awaiting onboarding —
    // the dialog is mounted only inside the v-else branch, so leaving
    // `initializing` true would mean the dialog never renders and the
    // await below would hang the startup flow forever.
    initializing.value = false;
    await runOnboardingIfNeeded();
    invoke("cleanup_old_binary").catch(() => {});
    return;
  }

  // Auto-connect failed. If the binary is missing, give the user a chance
  // to install it; the install-onboarding dialog lives in the v-else branch
  // so we must clear `initializing` before awaiting it (same reason as above).
  initializing.value = false;
  if (autoConnectCancelled) return;

  const recovered = await runInstallOnboardingIfNeeded(dataDir);
  if (autoConnectCancelled) return;

  if (recovered) {
    startAllPolling();
    router.push("/");
    await runOnboardingIfNeeded();
    invoke("cleanup_old_binary").catch(() => {});
    return;
  }

  router.replace("/connect");
}

// Tauri v2 rejects a command with either `Error: <msg>` or a named
// `InvokeError: <msg>` prefix depending on how the error is constructed.
// Normalize both shapes before comparing against sentinels like "manual".
function errMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^(?:[A-Za-z]\w*Error|Error):\s*/, "").trim();
}

// ── BOINC install onboarding (no binary) ────────────────────────

type InstallChoice = "install-succeeded" | "skip";

const installOptions = ref<BoincInstallOptions | null>(null);
const showInstallDialog = ref(false);
const installing = ref(false);
let installResolver: ((choice: InstallChoice) => void) | null = null;

async function runInstallOnboardingIfNeeded(dataDir: string): Promise<boolean> {
  if (managerSettingsStore.settings.installOnboardingCompleted) return false;

  let opts: BoincInstallOptions | undefined;
  try {
    opts = await invoke("detect_boinc_install_options");
  } catch {
    // Detection failure shouldn't block startup — fall through to ConnectView.
    return false;
  }

  if (!opts || opts.boinc_present) {
    // Binary exists but we still couldn't connect — not an install problem.
    return false;
  }

  installOptions.value = opts;
  showInstallDialog.value = true;
  loadingStatus.value = "";

  const choice = await new Promise<InstallChoice>((resolve) => {
    installResolver = resolve;
  });
  installResolver = null;
  showInstallDialog.value = false;
  installOptions.value = null;
  managerSettingsStore.settings.installOnboardingCompleted = true;

  if (choice !== "install-succeeded") return false;

  try {
    await connection.connectToLocal(dataDir);
  } catch {
    return false;
  }
  return connection.state === CONNECTION_STATE.CONNECTED;
}

async function handleInstallBrew() {
  const dataDir = defaultDataDir(await getOS());
  installing.value = true;
  try {
    await invoke("install_boinc_via_brew");
    try {
      await startBoincClient(dataDir);
    } catch (err) {
      const msg = errMessage(err).slice(0, 200);
      toastStore.show(
        msg || t("onboarding.install.brewError"),
        "error",
        8000,
      );
      installResolver?.("skip");
      return;
    }
    installResolver?.("install-succeeded");
  } catch (err) {
    const msg = errMessage(err).slice(0, 200);
    toastStore.show(
      msg || t("onboarding.install.brewError"),
      "error",
      8000,
    );
    installResolver?.("skip");
  } finally {
    installing.value = false;
  }
}

async function handleCopyCommand(cmd: string) {
  try {
    await navigator.clipboard.writeText(cmd);
    toastStore.show(t("onboarding.install.copied"), "success");
  } catch {
    // Clipboard unavailable (e.g. insecure origin) — ignore silently; the
    // command is still visible in the dialog for manual copy.
  }
}

async function handleOpenUrl(url: string) {
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank");
  }
  installResolver?.("skip");
}

function handleSkipInstall() {
  installResolver?.("skip");
}

// ── BOINC Manager takeover onboarding ───────────────────────────

const onboardingInfo = ref<ManagerAutostartInfo | null>(null);
const showOnboarding = ref(false);
let onboardingResolver: (() => void) | null = null;

async function runOnboardingIfNeeded() {
  // Single-user build: skip all first-run dialogs so the dashboard is
  // visible immediately with zero clicks.
  managerSettingsStore.settings.onboardingCompleted = true;
  return;

  let info: ManagerAutostartInfo | null = null;
  try {
    info = await invoke("detect_boinc_manager_autostart");
  } catch {
    // Detection is best-effort — a failure shouldn't block the app.
    managerSettingsStore.settings.onboardingCompleted = true;
    return;
  }

  if (!info) {
    managerSettingsStore.settings.onboardingCompleted = true;
    return;
  }

  onboardingInfo.value = info;
  showOnboarding.value = true;
  loadingStatus.value = "";

  await new Promise<void>((resolve) => {
    onboardingResolver = resolve;
  });
  onboardingResolver = null;
  managerSettingsStore.settings.onboardingCompleted = true;
}

async function handleTakeover() {
  const info = onboardingInfo.value;
  showOnboarding.value = false;
  if (!info) {
    onboardingResolver?.();
    return;
  }
  try {
    await invoke("disable_boinc_manager_autostart", { info });
    toastStore.show(t("onboarding.takeover.successToast"), "success");
  } catch (err) {
    const message = errMessage(err);
    if (message === "manual") {
      if (info.kind === "MacLoginItem") {
        // macOS SMAppService Login Items can't be toggled by third-party apps;
        // point the user at the exact System Settings pane.
        try {
          await invoke("open_login_items_settings");
        } catch {
          // Ignore — the instructional toast still points the user at the setting.
        }
        toastStore.show(t("onboarding.takeover.manualToast"), "info", 8000);
      } else if (
        info.kind === "LinuxAutostart" &&
        info.data.system_wide
      ) {
        // /etc/xdg/autostart can only be edited with root; show the path.
        toastStore.show(
          t("onboarding.takeover.linuxManualToast", {
            path: info.data.desktop_path,
          }),
          "info",
          10000,
        );
      } else if (info.kind === "WindowsRunKey" && info.data.hive === "HKLM") {
        // HKLM\...\Run requires admin to delete. Rather than a cryptic
        // permission-denied toast, point the user at the entry they need
        // to remove manually (or re-run BOINC Pulse elevated).
        toastStore.show(
          t("onboarding.takeover.windowsHklmManualToast", {
            valueName: info.data.value_name,
          }),
          "info",
          10000,
        );
      } else {
        toastStore.show(t("onboarding.takeover.errorToast"), "error");
      }
    } else {
      toastStore.show(t("onboarding.takeover.errorToast"), "error");
    }
  }
  onboardingResolver?.();
}

function handleKeepBoth() {
  showOnboarding.value = false;
  onboardingResolver?.();
}

function cancelAutoConnect() {
  autoConnectCancelled = true;
  initializing.value = false;
  router.replace("/connect");
}

// ── Tauri event listeners for system tray ───────────────────────
type UnlistenFn = () => void;
const unlisteners: UnlistenFn[] = [];

// Disable right-click context menu in the entire app,
// but allow native context menu in editable elements (input, textarea, contenteditable)
useEventListener(document, "contextmenu", (e) => {
  if (!isTextEditable(e.target)) {
    e.preventDefault();
  }
});

// Prevent Backspace from triggering browser-like back navigation in the WebView.
// Only allow Backspace in text-editable elements (text inputs, textareas, contenteditable).
const TEXT_INPUT_TYPES = new Set([
  "text",
  "password",
  "search",
  "email",
  "url",
  "tel",
  "number",
]);

function isTextEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(target.type);
  }
  return false;
}

onKeyStroke("Backspace", (e) => {
  if (!isTextEditable(e.target)) {
    e.preventDefault();
  }
});

onMounted(async () => {
  doUpdateCheck();
  autoConnect();

  try {
    const { listen } = await import("@tauri-apps/api/event");

    // Tray actions
    unlisteners.push(
      await listen<string>("tray-action", (event) => {
        switch (event.payload) {
          case "snooze_cpu":
            setRunMode(3, 3600).catch(() => {});
            break;
          case "snooze_gpu":
            setGpuMode(3, 3600).catch(() => {});
            break;
          case "resume_cpu":
            setRunMode(4, 0).catch(() => {});
            break;
          case "resume_gpu":
            setGpuMode(4, 0).catch(() => {});
            break;
        }
      }),
    );

    // Window close is handled in Rust (on_window_event in lib.rs)
  } catch {
    // Not in Tauri environment (e.g. tests, browser dev)
  }
});

onUnmounted(() => {
  unlisteners.forEach((fn) => fn());
});

async function doExit(doShutdownClient: boolean) {
  showExitConfirm.value = false;
  try {
    if (doShutdownClient) {
      await shutdownClient();
    }
    await disconnect();
  } catch {
    // ignore
  }
  if (updateOnExit.value && downloaded.value && !downloading.value) {
    try {
      const shouldRelaunch: boolean = await invoke("install_update");
      const process = await import("@tauri-apps/plugin-process");
      if (shouldRelaunch) {
        await process.relaunch();
      } else {
        await process.exit(0);
      }
      return;
    } catch {
      // Install failed — exit normally
    }
  }
  try {
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().destroy();
  } catch {
    // ignore
  }
}

const navGroups = computed(() => [
  {
    key: "computing",
    label: t("sidebar.computing"),
    items: [
      { path: "/", label: t("sidebar.overview"), icon: "grid" },
      { path: "/tasks", label: t("sidebar.tasks"), icon: "cpu" },
      { path: "/projects", label: t("sidebar.projects"), icon: "folder" },
      { path: "/notices", label: t("sidebar.notices"), icon: "bell" },
      { path: "/statistics", label: t("sidebar.statistics"), icon: "chart" },
    ],
  },
  {
    key: "system",
    label: t("sidebar.system"),
    items: [
      { path: "/disk", label: t("sidebar.diskUsage"), icon: "disk" },
      { path: "/host", label: t("sidebar.hostInfo"), icon: "monitor" },
    ],
  },
  {
    key: "advanced",
    label: t("sidebar.advanced"),
    collapsible: true,
    items: [
      { path: "/transfers", label: t("sidebar.transfers"), icon: "transfer" },
      { path: "/event-log", label: t("sidebar.eventLog"), icon: "message" },
    ],
  },
]);

function isActive(path: string): boolean {
  return route.path === path;
}

/* ---------- shell header ---------- */

const pageTitle = computed(() => {
  switch (route.path) {
    case "/":
      return t("sidebar.overview");
    case "/tasks":
      return t("sidebar.tasks");
    case "/projects":
      return t("sidebar.projects");
    case "/notices":
      return t("sidebar.notices");
    case "/statistics":
      return t("sidebar.statistics");
    case "/disk":
      return t("sidebar.diskUsage");
    case "/host":
      return t("sidebar.hostInfo");
    case "/transfers":
      return t("sidebar.transfers");
    case "/event-log":
      return t("sidebar.eventLog");
    default:
      return "BOINC Pulse";
  }
});

const pageSubtitle = computed(() => {
  if (route.path !== "/") return "";
  try {
    return new Intl.DateTimeFormat(locale.value.replace("_", "-"), {
      weekday: "long",
      month: "long",
      day: "numeric",
    }).format(new Date());
  } catch {
    return "";
  }
});

const activeTaskCount = computed(
  () => tasksStore.tasks.filter((task) => task.active_task).length,
);

function handleComputerConnected() {
  startAllPolling();
  router.push("/tasks");
}

// Auto-expand collapsed group when its route is active
watch(
  () => route.path,
  (path) => {
    for (const group of navGroups.value) {
      if (group.collapsible && group.items.some((i) => i.path === path)) {
        collapsedGroups.value = collapsedGroups.value.filter(
          (l) => l !== group.key,
        );
      }
    }
  },
);

let wasConnected = false;
watch(
  () => connection.state,
  async (newState) => {
    if (newState === CONNECTION_STATE.CONNECTED) {
      wasConnected = true;
    } else if (newState === CONNECTION_STATE.RECONNECTING) {
      // Don't reset wasConnected — we're trying to reconnect
    } else if (wasConnected && newState !== CONNECTION_STATE.CONNECTING) {
      wasConnected = false;
      notifyConnectionLost();
    }
  },
);

</script>

<template>
  <div v-if="initializing" class="loading-screen">
    <div class="ambient-bg" aria-hidden="true"></div>
    <div class="loading-content glass">
      <img
        class="loading-logo"
        src="/icon-dark.png"
        alt="BOINC Pulse"
        width="72"
        height="72"
      />
      <span class="loading-app-title">BOINC Pulse</span>
      <div class="loading-spinner"></div>
      <span class="loading-text">{{ loadingStatus }}</span>
      <button class="btn loading-cancel" @click="cancelAutoConnect">
        {{ $t("app.loading.cancel") }}
      </button>
    </div>
  </div>
  <div v-else class="app" :class="{ 'has-sidebar': hasSidebar }">
    <div class="ambient-bg" aria-hidden="true"></div>
    <a href="#main-content" class="skip-link">{{ $t("app.skipToContent") }}</a>
    <button
      v-if="hasSidebar"
      class="hamburger-btn"
      :aria-label="$t('sidebar.toggleSidebar')"
      @click="sidebarOpen = !sidebarOpen"
    >
      <svg viewBox="0 0 20 20" fill="currentColor" width="20" height="20">
        <path
          fill-rule="evenodd"
          d="M3 5a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 10a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zM3 15a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1z"
          clip-rule="evenodd"
        />
      </svg>
    </button>
    <div
      v-if="sidebarOpen && hasSidebar"
      class="sidebar-backdrop"
      @click="sidebarOpen = false"
    ></div>

    <!-- Floating glass navigation rail -->
    <aside v-if="hasSidebar" class="sidebar" :class="{ open: sidebarOpen }">
      <router-link
        to="/"
        class="brand"
        :aria-label="$t('sidebar.overview')"
        @click="sidebarOpen = false"
      >
        <img src="/icon-dark.png" alt="" width="36" height="36" draggable="false" />
      </router-link>

      <nav class="sidebar-nav" :aria-label="$t('sidebar.mainNav')">
        <div v-for="group in navGroups" :key="group.key" class="nav-group">
          <button
            v-if="group.collapsible"
            type="button"
            class="nav-group-label clickable"
            :aria-expanded="!isCollapsed(group.key)"
            @click="toggleCollapsed(group.key)"
          >
            <svg
              class="nav-group-chevron"
              :class="{ collapsed: isCollapsed(group.key) }"
              aria-hidden="true"
              width="12"
              height="12"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fill-rule="evenodd"
                d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                clip-rule="evenodd"
              />
            </svg>
            <span class="nav-group-text">{{ group.label }}</span>
          </button>
          <span v-else class="nav-group-label">
            <span class="nav-group-text">{{ group.label }}</span>
          </span>
          <Tooltip
            v-for="item in group.items"
            v-if="!group.collapsible || !isCollapsed(group.key)"
            :key="item.path"
            :text="item.label"
            placement="bottom"
          >
            <router-link
              :to="item.path"
              class="nav-item"
              :class="{ active: isActive(item.path) }"
              :aria-label="item.label"
              @click="sidebarOpen = false"
            >
              <span class="nav-icon-wrap">
                <component
                  :is="navIconFor(item.icon)"
                  class="nav-icon"
                  :size="19"
                  :stroke-width="1.6"
                />
              </span>
              <span class="nav-label">{{ item.label }}</span>
            </router-link>
          </Tooltip>
        </div>
      </nav>

      <div class="sidebar-footer">
        <Tooltip :text="$t('statusBar.clickToSwitch')" placement="bottom">
          <button
            type="button"
            class="sidebar-status"
            :aria-label="statusText"
            @click="showSelectComputer = true"
          >
            <span class="status-dot" :class="statusDotClass" />
            <span class="status-label">{{ statusText }}</span>
          </button>
        </Tooltip>
        <div class="sidebar-actions-btns">
          <Tooltip :text="$t('sidebar.preferences')" placement="bottom">
            <button
              class="sidebar-action-btn"
              :aria-label="$t('sidebar.preferences')"
              @click="
                prefsInitialTab = 'computing';
                showPreferences = true;
              "
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="19" height="19" aria-hidden="true">
                <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          </Tooltip>
          <Tooltip :text="$t('statusBar.about')" placement="bottom">
            <button
              class="sidebar-action-btn"
              :aria-label="$t('statusBar.about')"
              @click="showAbout = true"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="19" height="19" aria-hidden="true">
                <circle cx="12" cy="12" r="9.5" />
                <path d="M12 16v-4.5" />
                <path d="M12 8h.01" />
              </svg>
            </button>
          </Tooltip>
        </div>
      </div>
    </aside>

    <!-- Floating glass topbar (wide layout) -->
    <header v-if="hasSidebar" class="topbar glass">
      <div class="topbar-heading">
        <span class="topbar-page">{{ pageTitle }}</span>
        <span class="topbar-sub">{{ pageSubtitle }}</span>
      </div>
      <div class="topbar-right">
        <button
          type="button"
          class="status-pill"
          :title="statusText"
          @click="showSelectComputer = true"
        >
          <span class="status-dot" :class="statusDotClass" />
          <span class="status-pill-text">{{ statusText }}</span>
          <span v-if="activeTaskCount > 0" class="status-pill-sep">·</span>
          <span v-if="activeTaskCount > 0" class="status-pill-count">
            {{ t("overview.taskCount", { n: activeTaskCount }) }}
          </span>
        </button>
        <ActivityControls />
      </div>
    </header>

    <main
      id="main-content"
      class="main-content"
      :style="{ '--status-bar-offset': hasStatusBar ? '36px' : '0px' }"
    >
      <UpdateBanner v-if="updateAvailable && !dismissed" />
      <router-view />
    </main>

    <!-- Floating glass tab bar (compact < 900px layout) -->
    <nav v-if="hasSidebar" class="bottom-tabs glass" :aria-label="$t('sidebar.mainNav')">
      <router-link to="/" class="tab" :class="{ active: route.path === '/' }">
        <component :is="navIconFor('grid')" :size="20" :stroke-width="1.7" />
        <span>{{ $t("sidebar.overview") }}</span>
      </router-link>
      <router-link
        to="/tasks"
        class="tab"
        :class="{ active: route.path === '/tasks' }"
      >
        <component :is="navIconFor('cpu')" :size="20" :stroke-width="1.7" />
        <span>{{ $t("sidebar.tasks") }}</span>
      </router-link>
      <router-link
        to="/projects"
        class="tab"
        :class="{ active: route.path === '/projects' }"
      >
        <component :is="navIconFor('folder')" :size="20" :stroke-width="1.7" />
        <span>{{ $t("sidebar.projects") }}</span>
      </router-link>
      <router-link
        to="/statistics"
        class="tab"
        :class="{ active: route.path === '/statistics' }"
      >
        <component :is="navIconFor('chart')" :size="20" :stroke-width="1.7" />
        <span>{{ $t("sidebar.statistics") }}</span>
      </router-link>
      <button
        type="button"
        class="tab"
        :class="{ active: showMoreSheet }"
        :aria-expanded="showMoreSheet"
        @click="showMoreSheet = !showMoreSheet"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" width="20" height="20" aria-hidden="true">
          <circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" />
        </svg>
        <span>{{ $t("sidebar.more") }}</span>
      </button>
    </nav>

    <div
      v-if="showMoreSheet && hasSidebar"
      class="sheet-backdrop"
      @click="showMoreSheet = false"
    ></div>
    <div v-if="showMoreSheet && hasSidebar" class="more-sheet glass-panel">
      <button
        v-for="item in moreSheetItems"
        :key="item.path"
        type="button"
        class="sheet-item"
        @click="goFromSheet(item.path)"
      >
        <component :is="navIconFor(item.icon)" :size="18" :stroke-width="1.6" />
        <span>{{ item.label }}</span>
      </button>
      <button type="button" class="sheet-item" @click="openPreferences('computing')">
        <component :is="navIconFor('settings')" :size="18" :stroke-width="1.6" />
        <span>{{ $t("sidebar.preferences") }}</span>
      </button>
    </div>

    <StatusBar v-if="hasSidebar" />

    <PreferencesDialog
      :open="showPreferences"
      :initial-tab="prefsInitialTab"
      @close="showPreferences = false"
    />
    <AboutDialog :open="showAbout" @close="showAbout = false" />
    <SelectComputerDialog
      :open="showSelectComputer"
      @close="showSelectComputer = false"
      @connected="handleComputerConnected"
    />
    <ExitConfirmDialog
      :open="showExitConfirm"
      @close="showExitConfirm = false"
      @confirm="doExit"
    />
    <ProjectAttachWizard
      v-if="showAttachWizard"
      :open="showAttachWizard"
      @close="showAttachWizard = false"
    />
    <AccountManagerWizard
      v-if="showAcctMgr"
      :open="showAcctMgr"
      @close="showAcctMgr = false"
    />
    <OnboardingTakeoverDialog
      :open="showOnboarding"
      :info="onboardingInfo"
      @takeover="handleTakeover"
      @keep-both="handleKeepBoth"
    />
    <BoincInstallDialog
      v-if="installOptions"
      :open="showInstallDialog"
      :options="installOptions"
      :installing="installing"
      @install="handleInstallBrew"
      @skip="handleSkipInstall"
      @copy-command="handleCopyCommand"
      @open-url="handleOpenUrl"
    />
    <ToastContainer />
  </div>
</template>

<style>
@import "./styles/tokens.css";

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

html,
body,
#app {
  height: 100%;
  background: var(--color-bg);
}

body {
  font-family: var(--font-sans);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  background: var(--color-bg);
  font-size: var(--font-size-base);
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  overflow: hidden;
}

/* Global focus-visible outline for keyboard navigation (WCAG 2.4.7) */
:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 2px;
}

/* Remove default focus for mouse users */
:focus:not(:focus-visible) {
  outline: none;
}

::selection {
  background: rgba(155, 216, 255, 0.3);
  color: #fff;
}

/* ── Glass buttons ───────────────────────────────────────────── */

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 15px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.07);
  -webkit-backdrop-filter: blur(14px) saturate(150%);
  backdrop-filter: blur(14px) saturate(150%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  font-family: inherit;
  font-size: var(--font-size-sm);
  font-weight: 500;
  letter-spacing: 0.01em;
  color: var(--color-text-primary);
  cursor: pointer;
  transition:
    background var(--transition-fast),
    border-color var(--transition-fast),
    transform var(--transition-fast),
    color var(--transition-fast),
    box-shadow var(--transition-fast);
}

.btn:hover {
  background: rgba(255, 255, 255, 0.13);
  border-color: rgba(255, 255, 255, 0.26);
  transform: translateY(-1px);
}

.btn:active {
  transform: translateY(0);
}

.btn-primary {
  background: linear-gradient(180deg, #c8eaff 0%, #8fd2ff 100%);
  color: #06111f;
  border-color: rgba(255, 255, 255, 0.45);
  font-weight: 600;
  box-shadow:
    0 8px 24px -8px rgba(111, 195, 255, 0.6),
    inset 0 1px 0 rgba(255, 255, 255, 0.6);
}

.btn-primary:hover {
  background: linear-gradient(180deg, #dcf2ff 0%, #a5dcff 100%);
  border-color: rgba(255, 255, 255, 0.6);
}

.btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
  transform: none;
}

.btn-danger {
  color: var(--color-danger);
  border-color: rgba(255, 143, 163, 0.42);
  background: var(--color-danger-light);
}

.btn-danger:hover {
  background: rgba(255, 143, 163, 0.22);
  border-color: rgba(255, 143, 163, 0.6);
}

/* Global input dark mode support */
input,
textarea,
select {
  color-scheme: dark;
}

/* Global icon button style for drawer actions */
.btn.icon-btn {
  display: inline-flex !important;
  align-items: center;
  gap: 6px;
  padding-left: 10px !important;
}

.icon-btn svg {
  flex-shrink: 0;
  opacity: 0.75;
}

/* ── Dialogs: frosted veil + glass panel ─────────────────────── */

.dialog-overlay {
  background: rgba(3, 7, 14, 0.42) !important;
  -webkit-backdrop-filter: blur(16px) saturate(140%) !important;
  backdrop-filter: blur(16px) saturate(140%) !important;
  animation: overlay-in 0.22s ease;
}

.dialog-overlay > * {
  animation: dialog-in 0.26s cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes overlay-in {
  from {
    opacity: 0;
  }
}

@keyframes dialog-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.97);
  }
}
</style>

<style scoped>
/* ════════════════════════════════════════════════════════════════
   Ambient backdrop — pure CSS gradient light, no bitmap images
   ════════════════════════════════════════════════════════════════ */

.ambient-bg {
  position: fixed;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background:
    radial-gradient(1100px 780px at 6% -14%, rgba(98, 152, 255, 0.5), transparent 64%),
    radial-gradient(920px 720px at 104% 4%, rgba(84, 196, 214, 0.3), transparent 62%),
    radial-gradient(900px 760px at 66% 120%, rgba(104, 118, 255, 0.32), transparent 66%),
    linear-gradient(155deg, #0d1830 0%, #080e1c 46%, #05080f 100%);
}

.ambient-bg::before {
  content: "";
  position: absolute;
  inset: -22%;
  background:
    radial-gradient(closest-side at 32% 42%, rgba(155, 216, 255, 0.26), transparent 72%),
    radial-gradient(closest-side at 72% 58%, rgba(126, 140, 255, 0.24), transparent 72%);
  filter: blur(36px);
  animation: ambient-drift 28s ease-in-out infinite alternate;
}

.ambient-bg::after {
  content: "";
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse at 50% 42%, transparent 48%, rgba(2, 5, 12, 0.42) 100%);
}

@keyframes ambient-drift {
  from {
    transform: translate3d(-2%, -1%, 0) scale(1);
  }
  to {
    transform: translate3d(3%, 2%, 0) scale(1.08);
  }
}

/* ════════════════════════════════════════════════════════════════
   Shell
   ════════════════════════════════════════════════════════════════ */

.app {
  position: relative;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 14px;
}

.app > :not(.ambient-bg):not(.sidebar):not(.bottom-tabs):not(.more-sheet):not(.sheet-backdrop):not(.sidebar-backdrop):not(.hamburger-btn):not(.status-bar) {
  position: relative;
  z-index: 1;
}

.app.has-sidebar {
  /* Collapsed rail is 76px wide + 14px inset; expanded (>=1180px) overrides below. */
  --sidebar-width: 90px;
  padding: 14px 18px 14px calc(var(--sidebar-width) + 30px);
}

.main-content {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding-bottom: var(--status-bar-offset, 0px);
}

/* ── Sidebar: floating glass rail ─────────────────────────────── */

.sidebar {
  position: fixed;
  top: 14px;
  left: 14px;
  bottom: 14px;
  width: var(--rail-width);
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 14px 10px 12px;
  border-radius: 28px;
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0.11) 0%,
    rgba(255, 255, 255, 0.045) 55%,
    rgba(255, 255, 255, 0.03) 100%
  );
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight), var(--glass-shadow);
}

.brand {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 15px;
  flex-shrink: 0;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -8px rgba(111, 195, 255, 0.55);
  margin-bottom: 8px;
  transition: transform var(--transition-fast), box-shadow var(--transition-fast);
}

.brand:hover {
  transform: translateY(-1px) scale(1.03);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 10px 24px -8px rgba(111, 195, 255, 0.7);
}

.brand img {
  width: 30px;
  height: 30px;
  object-fit: contain;
}

.sidebar-nav {
  flex: 1;
  width: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 0;
  scrollbar-width: none;
}

.sidebar-nav::-webkit-scrollbar {
  display: none;
}

.nav-group {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding-bottom: 8px;
  margin-bottom: 4px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.nav-group:last-child {
  border-bottom: none;
}

.nav-group-label {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  height: 14px;
  font: var(--font-label);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
  user-select: none;
  background: none;
  border: none;
  font-family: inherit;
  overflow: hidden;
}

.nav-group-label.clickable {
  cursor: pointer;
  border-radius: 8px;
  transition: color var(--transition-fast);
}

.nav-group-label.clickable:hover {
  color: var(--color-text-secondary);
}

.nav-group-chevron {
  display: none;
  flex-shrink: 0;
  transition: transform 0.16s ease;
}

.nav-group-chevron.collapsed {
  transform: rotate(-90deg);
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 40px;
  border-radius: 14px;
  text-decoration: none;
  color: var(--color-text-secondary);
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-fast);
}

.nav-icon-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 10px;
  transition: background var(--transition-fast), box-shadow var(--transition-fast);
}

.nav-icon {
  flex-shrink: 0;
  opacity: 0.82;
  transition: opacity var(--transition-fast);
}

.nav-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.nav-item:hover {
  background: rgba(255, 255, 255, 0.07);
  color: var(--color-text-primary);
}

.nav-item:hover .nav-icon {
  opacity: 1;
}

.nav-item.active {
  color: var(--color-accent);
  background: rgba(155, 216, 255, 0.12);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 6px 18px -10px rgba(111, 195, 255, 0.6);
}

.nav-item.active .nav-icon-wrap {
  background: rgba(155, 216, 255, 0.18);
  box-shadow: 0 0 14px rgba(155, 216, 255, 0.35);
}

.nav-item.active .nav-icon {
  opacity: 1;
}

.nav-item.active::before {
  content: "";
  position: absolute;
  left: -11px;
  top: 50%;
  width: 3px;
  height: 18px;
  border-radius: 3px;
  transform: translateY(-50%);
  background: var(--color-accent);
  box-shadow: 0 0 10px rgba(155, 216, 255, 0.8);
}

.nav-group-label.clickable + .nav-item,
.nav-group-label + .nav-item {
  margin-top: 0;
}

/* ── Sidebar footer ───────────────────────────────────────────── */

.sidebar-footer {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}

.sidebar-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 44px;
  height: 30px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}

.sidebar-status:hover {
  background: rgba(155, 216, 255, 0.12);
  border-color: rgba(155, 216, 255, 0.3);
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-dot-connected {
  background: var(--color-success);
  box-shadow: 0 0 10px rgba(124, 224, 184, 0.85);
}

.status-dot-reconnecting {
  background: var(--color-warning);
  box-shadow: 0 0 10px rgba(240, 198, 116, 0.8);
  animation: pulse 1.5s ease-in-out infinite;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

.status-dot-error {
  background: var(--color-danger);
  box-shadow: 0 0 10px rgba(255, 143, 163, 0.8);
}

.status-dot-disconnected {
  background: var(--color-text-tertiary);
}

.status-label {
  display: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sidebar-actions-btns {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sidebar-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 1px solid transparent;
  border-radius: 13px;
  background: transparent;
  color: var(--color-text-tertiary);
  cursor: pointer;
  transition: all var(--transition-fast);
}

.sidebar-action-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.1);
  color: var(--color-text-primary);
}

/* ── Topbar ───────────────────────────────────────────────────── */

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  height: 56px;
  flex-shrink: 0;
  margin-bottom: 14px;
  padding: 0 12px 0 26px;
  border-radius: 999px;
}

.topbar-heading {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.topbar-page {
  font-size: 18px;
  font-weight: 500;
  letter-spacing: 0.01em;
  color: var(--color-text-primary);
  white-space: nowrap;
}

.topbar-sub {
  font-size: 12px;
  color: var(--color-text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.055);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: 12px;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}

.status-pill:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.2);
}

.status-pill-text {
  color: var(--color-text-primary);
}

.status-pill-sep {
  color: var(--color-text-tertiary);
}

.status-pill-count {
  color: var(--color-text-secondary);
}

/* ActivityControls docked in the topbar: horizontal, dropdown for per-resource rows */
.topbar :deep(.activity-controls) {
  position: relative;
  flex-direction: row;
  align-items: center;
  gap: 8px;
}

.topbar :deep(.mode-control) {
  gap: 8px;
}

.topbar :deep(.mode-label) {
  width: auto;
  font-size: 11px;
  color: var(--color-text-tertiary);
  letter-spacing: 0.04em;
}

.topbar :deep(.segmented) {
  flex: none;
  width: 108px;
  height: 30px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.12);
  padding: 2px;
  gap: 2px;
}

.topbar :deep(.segment) {
  border-right: none;
  border-radius: 999px;
  padding: 0;
  transition: background var(--transition-fast), color var(--transition-fast), box-shadow var(--transition-fast);
}

.topbar :deep(.segment svg) {
  width: 13px;
  height: 13px;
}

.topbar :deep(.segment:hover:not(.active)) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--color-text-primary);
}

.topbar :deep(.segment.active) {
  background: rgba(155, 216, 255, 0.22);
  color: var(--color-accent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 0 12px rgba(111, 195, 255, 0.35);
}

.topbar :deep(.expand-toggle) {
  width: 24px;
  height: 24px;
  border-radius: 999px;
}

.topbar :deep(.expand-toggle:hover) {
  background: rgba(255, 255, 255, 0.09);
}

.topbar :deep(.expandable) {
  display: none;
}

.topbar :deep(.expandable.open) {
  display: block;
  position: absolute;
  top: calc(100% + 98px);
  right: -64px;
  width: 236px;
  padding: 12px 14px;
  border-radius: 18px;
  background: var(--glass-bg-strong);
  -webkit-backdrop-filter: blur(30px) saturate(170%);
  backdrop-filter: blur(30px) saturate(170%);
  border: 1px solid var(--glass-border-strong);
  box-shadow: var(--glass-highlight), var(--glass-shadow-float);
  z-index: 40;
}

.topbar :deep(.expandable.open .expandable-inner) {
  gap: 8px;
  padding-top: 0;
}

.topbar :deep(.mode-control--child .mode-label) {
  width: 28px;
}

/* ── Loading screen ──────────────────────────────────────────── */

.loading-screen {
  position: relative;
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.loading-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 40px 48px;
  border-radius: 28px;
}

.loading-logo {
  width: 72px;
  height: 72px;
}

.loading-app-title {
  font-weight: 300;
  font-size: 24px;
  letter-spacing: 0.02em;
  color: var(--color-text-primary);
}

.loading-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid rgba(255, 255, 255, 0.14);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

.loading-text {
  font-size: var(--font-size-sm);
  color: var(--color-text-tertiary);
}

.loading-cancel {
  margin-top: 4px;
  padding: 6px 24px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ── Skip-to-content link (visible only on keyboard focus) ──── */

.skip-link {
  position: absolute;
  top: -100%;
  left: 16px;
  z-index: 1000;
  padding: 8px 16px;
  background: var(--glass-bg-strong);
  color: var(--color-text-primary);
  border: 1px solid var(--glass-border-strong);
  border-radius: var(--radius-md);
  font-size: var(--font-size-sm);
  text-decoration: none;
  transition: top 0.15s ease;
}

.skip-link:focus {
  top: 8px;
}

/* ── Hamburger (kept in DOM for a11y compatibility, never shown) ── */

.hamburger-btn {
  display: none;
}

.sidebar-backdrop {
  display: none;
}

/* ── Bottom tab bar & more sheet: compact layout only ───────── */

.bottom-tabs,
.more-sheet,
.sheet-backdrop {
  display: none;
}

/* ════════════════════════════════════════════════════════════════
   Wide screens ≥ 1180px: expand the rail into a labelled sidebar
   ════════════════════════════════════════════════════════════════ */

@media (min-width: 1180px) {
  .app.has-sidebar {
    --sidebar-width: 208px;
  }

  .sidebar {
    width: 208px;
    align-items: stretch;
    padding: 16px 12px 12px;
  }

  .brand {
    align-self: center;
    margin-bottom: 10px;
  }

  .nav-group {
    align-items: stretch;
    gap: 2px;
    padding-bottom: 8px;
  }

  .nav-group-label {
    justify-content: flex-start;
    height: auto;
    padding: 8px 12px 4px;
    font-size: 10px;
  }

  .nav-group-chevron {
    display: inline-block;
    position: static;
  }

  .nav-item {
    width: 100%;
    height: 38px;
    justify-content: flex-start;
    gap: 11px;
    padding: 0 10px;
  }

  .nav-icon-wrap {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
  }

  .nav-label {
    position: static;
    width: auto;
    height: auto;
    overflow: hidden;
    clip-path: none;
    font-size: 13px;
    font-weight: 450;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .nav-item.active::before {
    left: -12px;
  }

  .sidebar-footer {
    align-items: stretch;
  }

  .sidebar-status {
    width: 100%;
    height: 34px;
    justify-content: flex-start;
    padding: 0 12px;
  }

  .status-label {
    display: inline;
    font-size: 11px;
  }

  .sidebar-actions-btns {
    flex-direction: row;
    justify-content: center;
  }
}

/* ════════════════════════════════════════════════════════════════
   Compact layout < 900px: bottom glass tab bar, no rail/topbar
   ════════════════════════════════════════════════════════════════ */

@media (max-width: 899px) {
  .hamburger-btn,
  .sidebar,
  .sidebar-backdrop {
    display: none !important;
  }

  /* Compact header: just the screen title + date, actions live in the tab bar */
  .topbar {
    display: flex;
    flex-shrink: 0;
    height: 48px;
    margin: 12px 12px 2px;
    padding: 0 18px;
    gap: 8px;
  }

  .topbar-right {
    display: none;
  }

  .topbar-page {
    font-size: 19px;
  }

  .topbar-sub {
    display: inline;
    font-size: 11px;
  }

  .app,
  .app.has-sidebar {
    padding: 0;
  }

  .app.has-sidebar .main-content {
    padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px));
  }

  .bottom-tabs {
    position: fixed;
    left: 12px;
    right: 12px;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px));
    z-index: 35;
    display: flex;
    align-items: stretch;
    height: 62px;
    padding: 6px;
    gap: 2px;
    border-radius: 26px;
    background: linear-gradient(
      180deg,
      rgba(255, 255, 255, 0.13) 0%,
      rgba(255, 255, 255, 0.055) 100%
    );
    -webkit-backdrop-filter: blur(28px) saturate(175%);
    backdrop-filter: blur(28px) saturate(175%);
    border: 1px solid var(--glass-border);
    box-shadow: var(--glass-highlight), var(--glass-shadow-float);
  }

  .tab {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 0;
    border: none;
    border-radius: 20px;
    background: transparent;
    color: var(--color-text-tertiary);
    font-family: inherit;
    font-size: 10px;
    font-weight: 500;
    letter-spacing: 0.02em;
    text-decoration: none;
    cursor: pointer;
    position: relative;
    transition: color var(--transition-fast), background var(--transition-fast), box-shadow var(--transition-fast);
    -webkit-tap-highlight-color: transparent;
  }

  .tab.active {
    color: var(--color-accent);
    background: rgba(155, 216, 255, 0.13);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 4px 16px -6px rgba(111, 195, 255, 0.55);
  }

  .tab.active::after {
    content: "";
    position: absolute;
    bottom: 4px;
    left: 50%;
    width: 4px;
    height: 4px;
    border-radius: 50%;
    transform: translateX(-50%);
    background: var(--color-accent);
    box-shadow: 0 0 8px rgba(155, 216, 255, 0.9);
  }

  .tab:active {
    background: rgba(255, 255, 255, 0.06);
  }

  .sheet-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    background: rgba(3, 7, 14, 0.35);
    -webkit-backdrop-filter: blur(6px);
    backdrop-filter: blur(6px);
    z-index: 33;
  }

  .more-sheet {
    position: fixed;
    left: 16px;
    right: 16px;
    bottom: calc(84px + env(safe-area-inset-bottom, 0px));
    z-index: 36;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px;
    border-radius: 24px;
    animation: sheet-in 0.18s ease;
  }

  @keyframes sheet-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  .sheet-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border: none;
    background: transparent;
    border-radius: 16px;
    color: var(--color-text-primary);
    font-family: inherit;
    font-size: 14px;
    text-align: left;
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .sheet-item :deep(svg) {
    color: var(--color-accent);
  }

  .sheet-item:active,
  .sheet-item:hover {
    background: rgba(155, 216, 255, 0.12);
  }
}

</style>
