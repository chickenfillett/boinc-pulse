[English](README.md) | [简体中文](README.zh-CN.md)

<p align="center">
  <img src="docs/icon.png" alt="BOINC Pulse" width="128" height="128" />
</p>

<h1 align="center">BOINC Pulse</h1>

<p align="center">
  A calmer, clearer dashboard for BOINC volunteer computing.<br>
  BOINC Pulse is a modern frosted-glass desktop dashboard for BOINC: see what your machine is working on at a glance. Built with Tauri 2 + Vue 3.
</p>

<p align="center">
  <img src="docs/screenshot-en.png" alt="BOINC Pulse screenshot" width="820" />
</p>

## Features

- **Overview**: a single aggregate progress bar with one compact row per parallel task, four headline numbers (total credit, host credit, recent daily average, tasks completed), project credit share, and 30-day credit trend — all on one screen.
- **Tasks & Projects**: responsive tables for wide and narrow windows with sorting and filtering, task suspend/resume/abort, project attach wizard (login or create account), account manager support, project update/reset/detach, property dialogs, and structured error messages with a clear cause and next step.
- **Statistics**: per-project daily gained credit and recent daily average charts with selectable time ranges; local history takes over once two or more days have been recorded on this device.
- **My Contribution**: converts BOINC credit and completed tasks into project-specific units (protein folding tasks, search tasks, climate simulation tasks, etc.); ships 22 project rules plus a generic fallback, with an expandable basis showing the formula, source and verification date.
- **Notices & Event Log**: notice bodies are sanitized with DOMPurify before rendering; event log supports filtering and copying.
- **Disk Usage / Host Info / Transfers**: disk quota and per-project usage with a rounded frosted-glass ring chart, host hardware and coprocessor information with an on-demand CPU benchmark (BOINC Whetstone/Dhrystone) and its local history, and upload/download queue management.
- **Run Control**: full speed / power saving / pause, with CPU, GPU, and network activity controllable separately; stays in the system tray and can close to tray.
- **Preferences**: computing schedule, CPU / memory / disk limits, network and proxy, manager options, exclusive apps, and local history controls (storage stats, CSV export, clear); inspect the source of each setting (current value / override file / default).
- **Automatic Updates**: checks for and installs updates from this repository's GitHub Releases.

## Installation

Requires an installed [BOINC](https://boinc.berkeley.edu/download.php) client (BOINC Pulse is its graphical interface).

Download the installer for your platform from [Releases](https://github.com/chickenfillett/boinc-pulse/releases):

| Platform | Installer |
|---|---|
| macOS (Apple Silicon / Intel) | `BOINC-Pulse_macOS_ARM64.dmg` / `BOINC-Pulse_macOS_x86_64.dmg` |
| Windows (x86_64 / ARM64) | `BOINC-Pulse_Windows_x86_64.exe` / `BOINC-Pulse_Windows_ARM64.exe` |
| Linux (x86_64 / ARM64) | `BOINC-Pulse_Linux_x86_64.AppImage` / `BOINC-Pulse_Linux_ARM64.AppImage` |

> **First launch on macOS**: the app is not notarized with an Apple Developer ID, so Gatekeeper will block it the first time. Go to System Settings → Privacy & Security, click "Open Anyway" at the bottom, and the app can then be launched normally by double-clicking.

## Build from Source

Prerequisites: Node.js 22+, pnpm 11+, Rust stable (plus the Tauri system dependencies for your platform — see the [Tauri docs](https://v2.tauri.app/start/prerequisites/)).

```bash
pnpm install          # install frontend dependencies
pnpm dev              # frontend only (browser mode ships with an IPC mock for UI work)
pnpm tauri dev        # full desktop app (requires Rust)
pnpm build            # vue-tsc type check + vite production build
pnpm test             # vitest unit tests
pnpm lint             # oxlint
pnpm check:upstream   # verify no upstream identity leftovers remain
pnpm tauri build      # build installers
```

## Configuration

- **BOINC data directory**: uses each platform's standard path by default; change it in Settings → Manager or on the Connect page.
- **Remote host**: switch to a remote BOINC host from the Connect page or the status pill; custom ports and RPC passwords are supported.
- **Interface**: a single smoked-glass dark theme that automatically degrades for `prefers-reduced-motion` and `prefers-reduced-transparency`.

## Project Layout

```
src/views/        Pages (OverviewView is the main dashboard)
src/components/   Shared components and dialogs
src/styles/       tokens.css — the single source for color, glass, and typography tokens
src-tauri/        Rust backend (RPC, tray, updater)
```

## Acknowledgements

BOINC Pulse is a derivative of [Fresco](https://github.com/AufarZakiev/Fresco) by [Aufar Zakiev](https://github.com/AufarZakiev) (MIT License). It reuses Fresco's Tauri project skeleton, BOINC RPC layer, and test setup; the identity layer and interface have been rebuilt from scratch.

## License

[MIT](LICENSE)