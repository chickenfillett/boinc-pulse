<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { onKeyStroke } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import DOMPurify from "dompurify";
import {
  getAllProjectsList,
  lookupAccount,
  lookupAccountPoll,
  projectAttach,
  projectAttachPoll,
  getProjectConfig,
  getProjectConfigPoll,
  createAccount,
  createAccountPoll,
  computePasswdHash,
} from "../composables/useRpc";
import type { ProjectListEntry, ProjectConfig } from "../types/boinc";
import { useProjectsStore } from "../stores/projects";
import { useFocusTrap } from "@vueuse/integrations/useFocusTrap";
import {
  BOINC_ERROR_IN_PROGRESS,
  MAX_ATTACH_POLL_ATTEMPTS,
  ATTACH_POLL_DELAY_MS,
} from "../constants/boinc";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const dialogRef = ref<HTMLElement | null>(null);
const { activate, deactivate } = useFocusTrap(dialogRef);
watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      await nextTick();
      if (!props.open) return;
      activate();
    } else {
      deactivate();
    }
  },
  { immediate: true },
);

const { t } = useI18n();
const projects = useProjectsStore();

const step = ref(1);
const projectList = ref<ProjectListEntry[]>([]);
const loading = ref(false);
interface ErrorView {
  title: string;
  cause: string;
  action: string;
  raw: string;
}
const errorInfo = ref<ErrorView | null>(null);
const configNotice = ref("");
const loadError = ref("");
const search = ref("");
const manualUrl = ref("");

// Selected project
const selectedProject = ref<ProjectListEntry | null>(null);

// Credentials
const email = ref("");
const password = ref("");

// Result
const resultMessage = ref("");

const projectConfig = ref<ProjectConfig | null>(null);
const userName = ref("");
const teamName = ref("");
const termsAccepted = ref(false);
const authMode = ref<"login" | "create">("login");

const projectSiteUrl = computed(() => {
  const raw =
    selectedProject.value?.url ||
    projectConfig.value?.master_url ||
    manualUrl.value ||
    "";
  if (!raw) return "";
  try {
    const base = raw.endsWith("/") ? raw : `${raw}/`;
    return new URL("create_account_form.php", base).href;
  } catch {
    return raw;
  }
});

/** Both flags mean "cannot sign up from BOINC Manager" (project or client only). */
const creationDisabled = computed(
  () =>
    !!projectConfig.value?.account_creation_disabled ||
    !!projectConfig.value?.client_account_creation_disabled,
);

/**
 * Turn raw BOINC / project-server errors into a definite cause and next step.
 * The official Manager surfaces the server's English string verbatim; users
 * have no idea whether it is their PC, their password, or the project.
 */
function buildError(raw: string, context: "create" | "lookup" | "attach" | "config" | "list"): ErrorView {
  const text = (raw || "").trim();
  const low = text.toLowerCase();
  let key = "unknown";
  if (/invite|invitation/.test(low)) key = "invite";
  else if (
    /account creation.*(disabled|not allowed|closed)|creation.*(disabled|not allowed)|disabled.*account creation|client.*creation.*disabled/.test(low)
  )
    key = "disabled";
  else if (
    context === "create" &&
    /user\s?name|username/.test(low) &&
    /exist|taken|in use|already|registered/.test(low)
  )
    key = "usernameTaken";
  else if (
    /email/.test(low) &&
    /exist|already|in use|registered|duplicate/.test(low)
  )
    key = "emailExists";
  else if (
    /passw|password|passwd/.test(low) &&
    /short|weak|length|at least|\d+\s*char|too|invalid|missing/.test(low)
  )
    key = "weakPassword";
  else if (
    /email/.test(low) &&
    /invalid|bad|missing|malformed|not valid|required/.test(low)
  )
    key = "invalidEmail";
  else if (
    context === "lookup" &&
    /not found|no account|unknown|invalid|incorrect|check.*(email|password)|email address and password|bad (email|password)|authentication|login failed/.test(low)
  )
    key = "lookupFailed";
  else if (/missing.*(parameter|field|name|email)|bad parameter/.test(low))
    key = "missingFields";
  else if (
    /timed? ?out|timeout|could ?n[o']?t connect|could not connect|failed to connect|network|resolve (host|name)|dns|unreachable|connection refused|temporarily unavailable|maintenance|service unavailable|50[234]/.test(low)
  )
    key = "network";
  else if (context === "attach" && /not found|invalid|unable|failed|rejected|error/.test(low))
    key = "attachRejected";

  const minLen = projectConfig.value?.min_passwd_length;
  const trp = (part: "title" | "cause" | "action") =>
    t(`projectAttach.errors.${key}.${part}`, { min: minLen || 8 });
  return { title: trp("title"), cause: trp("cause"), action: trp("action"), raw: text };
}

function showError(
  raw: string,
  context: "create" | "lookup" | "attach" | "config" | "list",
  fallback = "",
) {
  errorInfo.value = buildError(raw || fallback, context);
}

function showValidation(title: string) {
  errorInfo.value = { title, cause: "", action: "", raw: "" };
}

function clearError() {
  errorInfo.value = null;
}

const filteredProjects = computed(() => {
  if (!search.value) return projectList.value;
  const query = search.value.toLowerCase();
  return projectList.value.filter(
    (p) =>
      p.name.toLowerCase().includes(query) ||
      p.description.toLowerCase().includes(query) ||
      p.general_area.toLowerCase().includes(query),
  );
});

onMounted(async () => {
  try {
    projectList.value = await getAllProjectsList();
  } catch {
    // Will load when dialog opens
  }
});

async function loadProjects() {
  if (projectList.value.length > 0) return;
  loading.value = true;
  try {
    projectList.value = await getAllProjectsList();
  } catch (e) {
    loadError.value = buildError(String(e), "list").title;
  } finally {
    loading.value = false;
  }
}

function selectProject(project: ProjectListEntry) {
  selectedProject.value = project;
  manualUrl.value = project.url;
  clearError();
  fetchConfig();
}

function goToStep2Manual() {
  if (!manualUrl.value.trim()) return;
  selectedProject.value = null;
  fetchConfig();
}

async function fetchConfig() {
  step.value = 2;
  loading.value = true;
  clearError();
  configNotice.value = "";
  loadError.value = "";
  projectConfig.value = null;

  try {
    const url = selectedProject.value?.url || manualUrl.value;
    await getProjectConfig(url);

    let attempts = 0;
    let config;
    while (attempts < MAX_ATTACH_POLL_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, ATTACH_POLL_DELAY_MS));
      config = await getProjectConfigPoll();
      if (config.error_num !== BOINC_ERROR_IN_PROGRESS) break;
      attempts++;
    }

    if (config && config.error_num === 0) {
      projectConfig.value = config;
      if (
        config.account_creation_disabled ||
        config.client_account_creation_disabled
      ) {
        authMode.value = "login";
      }
      if (config.terms_of_use) {
        step.value = 3;
      } else {
        step.value = 4;
      }
    } else {
      // Do not silently pretend rules are unknown: explain and continue with login.
      configNotice.value = t("projectAttach.configUnavailable");
      authMode.value = "login";
      step.value = 4;
    }
  } catch (e) {
    configNotice.value = t("projectAttach.configUnavailable");
    authMode.value = "login";
    step.value = 4;
    void e;
  } finally {
    loading.value = false;
  }
}

async function doAttach() {
  if (!email.value || !password.value) {
    showValidation(t("projectAttach.enterCredentials"));
    return;
  }
  if (authMode.value === "create" && creationDisabled.value) {
    showError("account creation is disabled", "create");
    return;
  }

  const url = selectedProject.value?.url || manualUrl.value;
  if (!url) return;

  step.value = 5;
  clearError();
  loading.value = true;

  try {
    const passwdHash = await computePasswdHash(email.value, password.value);

    if (authMode.value === "create") {
      // Create account flow
      await createAccount(
        url,
        email.value,
        passwdHash,
        userName.value,
        teamName.value,
      );

      let attempts = 0;
      let accountResult;
      while (attempts < MAX_ATTACH_POLL_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, ATTACH_POLL_DELAY_MS));
        accountResult = await createAccountPoll();
        if (accountResult.error_num !== BOINC_ERROR_IN_PROGRESS) break;
        attempts++;
      }

      if (!accountResult || accountResult.error_num !== 0) {
        showError(
          accountResult?.error_msg || "",
          "create",
          t("projectAttach.accountCreationFailed"),
        );
        step.value = 4;
        loading.value = false;
        return;
      }

      const name =
        selectedProject.value?.name || projectConfig.value?.name || "";
      await projectAttach(url, accountResult.authenticator, name);
    } else {
      // Login flow
      await lookupAccount(url, email.value, passwdHash);

      let attempts = 0;
      let accountResult;
      while (attempts < MAX_ATTACH_POLL_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, ATTACH_POLL_DELAY_MS));
        accountResult = await lookupAccountPoll();
        if (accountResult.error_num !== BOINC_ERROR_IN_PROGRESS) break;
        attempts++;
      }

      if (!accountResult || accountResult.error_num !== 0) {
        showError(
          accountResult?.error_msg || "",
          "lookup",
          t("projectAttach.accountLookupFailed"),
        );
        step.value = 4;
        loading.value = false;
        return;
      }

      const name =
        selectedProject.value?.name || projectConfig.value?.name || "";
      await projectAttach(url, accountResult.authenticator, name);
    }

    // Poll for attach result
    let attempts = 0;
    let attachResult;
    while (attempts < MAX_ATTACH_POLL_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, ATTACH_POLL_DELAY_MS));
      attachResult = await projectAttachPoll();
      if (attachResult.error_num !== BOINC_ERROR_IN_PROGRESS) break;
      attempts++;
    }

    if (attachResult && attachResult.error_num === 0) {
      resultMessage.value = t("projectAttach.success");
      step.value = 6;
      projects.fetchProjects();
    } else {
      showError(
        attachResult?.messages?.join(", ") || "",
        "attach",
        t("projectAttach.attachFailed"),
      );
      step.value = 4;
    }
  } catch (e) {
    showError(String(e), "create");
    step.value = 4;
  } finally {
    loading.value = false;
  }
}

function reset() {
  step.value = 1;
  clearError();
  configNotice.value = "";
  loadError.value = "";
  search.value = "";
  email.value = "";
  password.value = "";
  selectedProject.value = null;
  manualUrl.value = "";
  resultMessage.value = "";
  projectConfig.value = null;
  userName.value = "";
  teamName.value = "";
  termsAccepted.value = false;
  authMode.value = "login";
  loadProjects();
}

function close() {
  reset();
  emit("close");
}

onKeyStroke("Escape", () => {
  if (!props.open) return;
  close();
});
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="dialog-overlay" @click.self="close">
      <div
        ref="dialogRef"
        class="wizard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-attach-wizard-title"
      >
        <div class="wizard-header">
          <h3 id="project-attach-wizard-title">
            {{
              step === 1
                ? $t("projectAttach.title")
                : step === 2
                  ? $t("projectAttach.loading")
                  : step === 3
                    ? $t("projectAttach.termsOfUse")
                    : step === 4
                      ? $t("projectAttach.account")
                      : step === 5
                        ? $t("projectAttach.attaching")
                        : $t("projectAttach.done")
            }}
          </h3>
          <button class="close-btn" aria-label="Close" @click="close">
            &times;
          </button>
        </div>

        <!-- Step 1: Choose project -->
        <div v-if="step === 1" class="wizard-body">
          <input
            v-model="search"
            type="text"
            class="search-input"
            :placeholder="$t('projectAttach.searchPlaceholder')"
            @focus="loadProjects"
          />

          <div v-if="loading" class="wizard-loading">
            {{ $t("projectAttach.loadingList") }}
          </div>
          <div v-else-if="loadError" class="wizard-error" role="alert">
            <strong>{{ loadError }}</strong>
            <p>{{ $t("projectAttach.errors.network.action") }}</p>
          </div>

          <div v-else class="project-list">
            <div
              v-for="p in filteredProjects"
              :key="p.url"
              class="project-item"
              @click="selectProject(p)"
            >
              <div class="project-name">{{ p.name }}</div>
              <div class="project-area">
                {{ p.general_area }} — {{ p.specific_area }}
              </div>
              <div class="project-desc">{{ p.description }}</div>
            </div>
            <div
              v-if="!loading && filteredProjects.length === 0"
              class="no-results"
            >
              {{ $t("projectAttach.noResults") }}
            </div>
          </div>

          <div class="manual-url">
            <span class="manual-label">{{
              $t("projectAttach.orEnterUrl")
            }}</span>
            <div class="manual-row">
              <input
                v-model="manualUrl"
                type="text"
                placeholder="https://..."
              />
              <button
                class="btn btn-primary"
                :disabled="!manualUrl.trim()"
                @click="goToStep2Manual"
              >
                {{ $t("projectAttach.next") }}
              </button>
            </div>
          </div>
        </div>

        <!-- Step 2: Loading project config -->
        <div v-if="step === 2" class="wizard-body wizard-center">
          <div class="spinner"></div>
          <p>{{ $t("projectAttach.fetchingConfig") }}</p>
        </div>

        <!-- Step 3: Terms of use -->
        <div v-if="step === 3" class="wizard-body">
          <div
            class="terms-box"
            v-if="projectConfig?.terms_of_use_is_html"
            v-html="DOMPurify.sanitize(projectConfig.terms_of_use)"
          ></div>
          <pre v-else class="terms-box terms-text">{{
            projectConfig?.terms_of_use
          }}</pre>
          <label class="terms-accept">
            <input v-model="termsAccepted" type="checkbox" />
            <span>{{ $t("projectAttach.acceptTerms") }}</span>
          </label>
          <div class="wizard-actions">
            <button class="btn" @click="step = 1">
              {{ $t("projectAttach.back") }}
            </button>
            <button
              class="btn btn-primary"
              :disabled="!termsAccepted"
              @click="step = 4"
            >
              {{ $t("projectAttach.continue") }}
            </button>
          </div>
        </div>

        <!-- Step 4: Credentials -->
        <div v-if="step === 4" class="wizard-body">
          <div class="cred-project">
            {{ selectedProject?.name || projectConfig?.name || manualUrl }}
          </div>

          <div v-if="configNotice" class="wizard-notice warn">
            <p>{{ configNotice }}</p>
          </div>

          <div v-if="creationDisabled" class="wizard-notice" role="status">
            <strong>{{ $t("projectAttach.creationDisabledTitle") }}</strong>
            <p>{{ $t("projectAttach.creationDisabledBody") }}</p>
            <a
              v-if="projectSiteUrl"
              :href="projectSiteUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="wizard-link"
            >
              {{ $t("projectAttach.openProjectSite") }} ↗
            </a>
          </div>

          <div v-if="!creationDisabled" class="auth-tabs">
            <button
              class="auth-tab"
              :class="{ active: authMode === 'login' }"
              @click="authMode = 'login'"
            >
              {{ $t("projectAttach.login") }}
            </button>
            <button
              class="auth-tab"
              :class="{ active: authMode === 'create' }"
              @click="authMode = 'create'"
            >
              {{ $t("projectAttach.createAccount") }}
            </button>
          </div>

          <div v-if="errorInfo" class="wizard-error" role="alert">
            <strong>{{ errorInfo.title }}</strong>
            <p v-if="errorInfo.cause">{{ errorInfo.cause }}</p>
            <p v-if="errorInfo.action" class="wizard-error-action">
              {{ errorInfo.action }}
            </p>
            <a
              v-if="projectSiteUrl"
              :href="projectSiteUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="wizard-link"
            >
              {{ $t("projectAttach.openProjectSite") }} ↗
            </a>
            <details v-if="errorInfo.raw" class="wizard-raw">
              <summary>{{ $t("projectAttach.serverDetails") }}</summary>
              <code>{{ errorInfo.raw }}</code>
            </details>
          </div>

          <label class="field">
            <span>{{ $t("projectAttach.email") }}</span>
            <input v-model="email" type="email" placeholder="you@example.com" />
          </label>
          <label class="field">
            <span>{{ $t("projectAttach.password") }}</span>
            <input v-model="password" type="password" />
          </label>
          <template v-if="authMode === 'create'">
            <label class="field">
              <span>{{
                projectConfig?.uses_username
                  ? $t("projectAttach.username")
                  : $t("projectAttach.name")
              }}</span>
              <input v-model="userName" type="text" />
            </label>
            <label class="field">
              <span>{{ $t("projectAttach.teamOptional") }}</span>
              <input v-model="teamName" type="text" />
            </label>
          </template>

          <div class="wizard-actions">
            <button
              class="btn"
              @click="step = projectConfig?.terms_of_use ? 3 : 1"
            >
              {{ $t("projectAttach.back") }}
            </button>
            <button class="btn btn-primary" @click="doAttach">
              {{
                authMode === "create"
                  ? $t("projectAttach.createAndAttach")
                  : $t("projectAttach.attach")
              }}
            </button>
          </div>
        </div>

        <!-- Step 5: Progress -->
        <div v-if="step === 5" class="wizard-body wizard-center">
          <div class="spinner"></div>
          <p>{{ $t("projectAttach.attachingToProject") }}</p>
        </div>

        <!-- Step 6: Success -->
        <div v-if="step === 6" class="wizard-body wizard-center">
          <div class="success-icon">&#10003;</div>
          <p>{{ resultMessage }}</p>
          <button class="btn btn-primary" @click="close">
            {{ $t("projectAttach.done") }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.dialog-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
  backdrop-filter: blur(2px);
}

.wizard {
  background: var(--color-bg);
  border-radius: var(--radius-lg);
  width: min(520px, 95vw);
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-lg);
}

.wizard-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--color-border);
}

.wizard-header h3 {
  margin: 0;
  font-size: var(--font-size-lg);
  font-weight: 600;
}

.close-btn {
  background: none;
  border: none;
  font-size: 20px;
  color: var(--color-text-tertiary);
  cursor: pointer;
  padding: 4px;
  line-height: 1;
}

.close-btn:hover {
  color: var(--color-text-primary);
}

.wizard-body {
  padding: 16px 20px;
  flex: 1;
  overflow-y: auto;
}

.wizard-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 200px;
  gap: var(--space-lg);
}

.wizard-loading {
  padding: var(--space-2xl);
  text-align: center;
  color: var(--color-text-secondary);
}

.wizard-error {
  color: var(--color-danger);
  font-size: var(--font-size-sm);
  margin-bottom: var(--space-md);
  padding: 10px 12px;
  background: var(--color-danger-light);
  border-radius: var(--radius-sm);
  line-height: 1.5;
}
.wizard-error strong {
  display: block;
  margin-bottom: 4px;
}
.wizard-error p {
  margin: 0 0 4px;
  color: var(--color-text-secondary);
}
.wizard-error-action {
  color: var(--color-text-primary) !important;
  font-weight: 500;
}
.wizard-notice {
  font-size: var(--font-size-sm);
  line-height: 1.5;
  margin-bottom: var(--space-md);
  padding: 10px 12px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  color: var(--color-text-secondary);
}
.wizard-notice strong {
  display: block;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}
.wizard-notice p {
  margin: 0 0 6px;
}
.wizard-notice.warn {
  border-color: var(--color-warning);
  color: var(--color-warning);
}
.wizard-link {
  display: inline-block;
  margin-top: 2px;
  color: var(--color-accent-text);
  font-weight: 500;
  text-decoration: none;
}
.wizard-link:hover {
  text-decoration: underline;
}
.wizard-raw {
  margin-top: 8px;
  color: var(--color-text-tertiary);
}
.wizard-raw summary {
  cursor: pointer;
  font-size: var(--font-size-xs);
}
.wizard-raw code {
  display: block;
  margin-top: 4px;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--font-size-xs);
  color: var(--color-text-secondary);
}

.search-input {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-base);
  margin-bottom: var(--space-md);
  background: var(--color-bg);
}

.project-list {
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-lg);
}

.project-item {
  padding: 10px 12px;
  cursor: pointer;
  border-bottom: 1px solid var(--color-border-light);
  transition: background var(--transition-fast);
}

.project-item:last-child {
  border-bottom: none;
}

.project-item:hover {
  background: var(--color-bg-secondary);
}

.project-name {
  font-weight: 500;
  font-size: var(--font-size-base);
  margin-bottom: 2px;
}

.project-area {
  font-size: var(--font-size-xs);
  color: var(--color-text-tertiary);
  margin-bottom: 4px;
}

.project-desc {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.no-results {
  padding: var(--space-xl);
  text-align: center;
  color: var(--color-text-tertiary);
}

.manual-url {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-md);
}

.manual-label {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  display: block;
  margin-bottom: var(--space-sm);
}

.manual-row {
  display: flex;
  gap: var(--space-sm);
}

.manual-row input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-base);
}

.cred-project {
  font-weight: 500;
  padding: 10px 12px;
  background: var(--color-bg-secondary);
  border-radius: var(--radius-sm);
  margin-bottom: var(--space-lg);
  font-size: var(--font-size-md);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: var(--space-md);
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

.field input {
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  font-size: var(--font-size-base);
  color: var(--color-text-primary);
}

.wizard-actions {
  display: flex;
  gap: var(--space-sm);
  justify-content: flex-end;
  margin-top: var(--space-lg);
}

.spinner {
  width: 32px;
  height: 32px;
  border: 3px solid var(--color-border);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.success-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--color-success-light);
  color: var(--color-success);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
  font-weight: 700;
}

.terms-box {
  max-height: 300px;
  overflow-y: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 12px;
  margin-bottom: var(--space-md);
  font-size: var(--font-size-sm);
  line-height: 1.6;
  background: var(--color-bg-secondary);
}

.terms-text {
  white-space: pre-wrap;
  font-family: inherit;
}

.terms-accept {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-md);
  margin-bottom: var(--space-md);
  cursor: pointer;
}

.terms-accept input[type="checkbox"] {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
}

.auth-tabs {
  display: flex;
  gap: 0;
  margin-bottom: var(--space-lg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.auth-tab {
  flex: 1;
  padding: 8px 16px;
  border: none;
  background: var(--color-bg);
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
  cursor: pointer;
  font-weight: 500;
  transition: all var(--transition-fast);
}

.auth-tab.active {
  background: var(--color-accent);
  color: white;
}
</style>
