# AGENTS.md — BOINC Pulse 开发约定

项目：**BOINC Pulse** —— 基于 Tauri 2 + Vue 3 + Pinia + TypeScript 的 BOINC 桌面仪表盘（Fresco 的 MIT 衍生作品）。

## 常用命令

| 命令 | 说明 |
|---|---|
| `pnpm dev` | 仅启动前端（`http://127.0.0.1:1420`）；非 Tauri 环境自动加载 `src/mocks` 的 IPC mock，可直接用浏览器调试界面 |
| `pnpm build` | `vue-tsc --noEmit` + `vite build` |
| `pnpm test` | vitest 全量单测（happy-dom） |
| `pnpm lint` | oxlint |
| `pnpm i18n:check` | 检查 8 套语言文案的 key 是否对齐 |
| `pnpm check:upstream` | 确认仓库内没有上游 Fresco 标识残留 |
| `pnpm tauri dev` / `pnpm tauri build` | 桌面壳（需要 Rust 工具链） |

## 目录约定

- `src/views/` 页面级组件；`src/components/` 通用组件与弹窗；`src/stores/` Pinia store；`src/composables/` 组合式逻辑；`src/i18n/locales/` 8 套语言文案。
- `src/styles/tokens.css` 是所有颜色、玻璃材质、圆角、排版的唯一来源。**改 UI 前先读它**：组件里不要再写 `#0a0a0f`、`rgba(...)` 之类硬编码底色，直接用 `.glass` / `.glass-sm` / `.glass-panel` / `.glass-chip` 与 `--color-*` 变量。
- `src-tauri/` 是 Rust 后端（RPC、托盘、更新器）；包名 `boinc-pulse`，库名 `boinc_pulse_lib`，二进制名 `boinc-pulse`。

## UI 约定（磨砂玻璃）

- 背景是 `App.vue` 里的 `.ambient-bg`（纯 CSS 渐变光斑，不引入任何背景图片）。
- 卡片 / 面板 / 弹窗统一用 `.glass` 系列工具类；不要用不透明实心底色 + 1px 灰描边。
- 配色克制：冷白 / 灰蓝为主，唯一强调色 `--color-accent`（冰蓝 `#9BD8FF`），状态色低饱和只做点缀。
- 数字用 `--font-metric` / `--font-hero`（细字重、大字号），标签用 `--font-label`（11px、字距 0.04em）。
- 尊重 `prefers-reduced-motion` 与 `prefers-reduced-transparency`。

## 提交

- `.githooks/pre-commit` 会跑 oxlint、vue-tsc、vitest，装了 cargo 时再跑 clippy + cargo test。紧急情况下可用 `SKIP_HOOKS=1 git commit ...` 跳过。
- 不要把任何第三方上游仓库的名字、链接、图标、文案带回来：更新源固定为本仓库 `chickenfillett/boinc-pulse`。