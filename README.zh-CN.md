[English](README.md) | 简体中文

<p align="center">
  <img src="docs/icon.png" alt="BOINC Pulse" width="128" height="128" />
</p>

<h1 align="center">BOINC Pulse</h1>

<p align="center">
  一块会呼吸的分布式算力概览台。<br>
  BOINC Pulse 是面向 BOINC 志愿计算的现代化桌面仪表盘：磨砂玻璃质感、单屏看清运行状态，基于 Tauri 2 + Vue 3 构建。
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="BOINC Pulse 截图" width="820" />
</p>

## 功能

- **概览台**：一条并行任务总进度条加每个任务的精简进度行，四张核心指标卡（总积分、本机积分、近期日均、累计完成任务），项目积分占比与近 30 天积分趋势，一屏看清。
- **任务 / 项目**：宽屏表格 + 窄屏自适应布局，支持排序、筛选、任务暂停/恢复/终止、添加项目向导（登录已有账户或创建账户）、账户管理器接入、项目更新/重置/移除、项目与任务属性查看，以及带原因和下一步指引的结构化错误提示。
- **统计**：按项目查看每日新增积分与近期日均积分图表，支持切换时间范围；本机记录满 2 天后自动改用本地历史。
- **我的贡献**：把 BOINC 积分和已完成任务换算成每个项目自己的贡献单位（如蛋白质折叠任务、搜索任务、气候模拟任务）；内置 22 个项目规则与通用兜底，可展开查看换算口径、来源和核验日期。
- **通知 / 事件日志**：通知正文经过 DOMPurify 清洗后安全渲染；事件日志支持筛选与复制。
- **磁盘 / 主机 / 传输**：磁盘配额与各项目占用展示，主机硬件与 Coprocessor 信息，主机信息页内置按需 CPU 性能体检（BOINC Whetstone / Dhrystone）及其本地历史，上传下载队列管理。
- **运行控制**：全速 / 节能 / 暂停（CPU、GPU、网络分别可控），托盘常驻，支持关闭到托盘。
- **偏好设置**：计算时段、CPU / 内存 / 磁盘限制、网络与代理、管理器选项、互斥应用，以及本地历史管理（占用统计、CSV 导出、清空）；支持查看每项设置的来源（当前值 / 覆盖文件 / 默认值）。
- **自动更新**：从本仓库的 GitHub Releases 检查并安装更新。

## 安装

需要本机已安装 [BOINC](https://boinc.berkeley.edu/download.php) 客户端（BOINC Pulse 只是它的图形界面）。

到 [Releases](https://github.com/chickenfillett/boinc-pulse/releases) 下载对应平台安装包：

| 平台 | 安装包 |
|---|---|
| macOS（Apple Silicon / Intel） | `BOINC-Pulse_macOS_ARM64.dmg` / `BOINC-Pulse_macOS_x86_64.dmg` |
| Windows（x86_64 / ARM64） | `BOINC-Pulse_Windows_x86_64.exe` / `BOINC-Pulse_Windows_ARM64.exe` |
| Linux（x86_64 / ARM64） | `BOINC-Pulse_Linux_x86_64.AppImage` / `BOINC-Pulse_Linux_ARM64.AppImage` |

> **macOS 首次打开**：应用未做 Apple Developer ID 公证，首次启动会被 Gatekeeper 拦截。请在「系统设置 → 隐私与安全性」底部点击「仍要打开」，之后即可正常双击启动。

## 从源码构建

前置：Node.js 22+、pnpm 11+、Rust stable（以及各平台 Tauri 的系统依赖，见 [Tauri 文档](https://v2.tauri.app/start/prerequisites/)）。

```bash
pnpm install          # 安装前端依赖
pnpm dev              # 仅前端（浏览器模式自带 IPC mock，便于调 UI）
pnpm tauri dev        # 完整桌面应用（需要 Rust）
pnpm build            # vue-tsc 类型检查 + vite 生产构建
pnpm test             # vitest 单元测试
pnpm lint             # oxlint
pnpm check:upstream   # 确认仓库内没有上游残留标识
pnpm tauri build      # 打安装包
```

## 配置

- **BOINC 数据目录**：默认使用各平台标准路径，可在「设置 → 管理器」或连接页中修改。
- **远程主机**：在连接页或左下角状态胶囊中切换到远程 BOINC 主机（支持自定义端口与 RPC 密码）。
- **界面**：只有一套烟熏磨砂玻璃深色主题，跟随系统 `prefers-reduced-motion` / `prefers-reduced-transparency` 自动降级。

## 目录速览

```
src/views/        各页面（OverviewView 为概览台）
src/components/   通用组件与全部弹窗
src/styles/       tokens.css —— 颜色、玻璃材质、排版 token 的唯一来源
src-tauri/        Rust 后端（RPC、托盘、更新器）
```

## 致谢

BOINC Pulse 是 [Aufar Zakiev](https://github.com/AufarZakiev) 的 [Fresco](https://github.com/AufarZakiev/Fresco)（MIT 许可）的衍生作品：沿用了其 Tauri 工程骨架、BOINC RPC 层与测试体系，界面与身份层已整体重做。

## 许可

[MIT](LICENSE)