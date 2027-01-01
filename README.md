[English](README.en.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="128" alt="Momentum" />
  </picture>
</p>

<h1 align="center">Momentum</h1>

<p align="center">基于 Pi Coding Agent 的开源桌面 AI 编程工作台</p>

<p align="center"><a href="https://fbxiaomo.github.io/Momentum/">官方网站</a> · <a href="https://fbxiaomo.github.io/Momentum/download.html">下载中心</a></p>

<p align="center">
  <a href="https://github.com/FBxiaomo/Momentum/releases/latest"><img src="https://img.shields.io/github/v/release/FBxiaomo/Momentum?style=flat-square&amp;color=16a34a" alt="最新公开版本" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-green?style=flat-square" alt="GPL-3.0-or-later 许可证" /></a>
</p>

Momentum 把项目文件、AI 会话、运行命令和交付结果放在一个桌面工作台里。可以打开现有代码库直接开始，也可以从新项目出发，用可交互原型确认界面后再实现。应用支持中文和英文，使用 [Pi Coding Agent](https://github.com/earendil-works/pi) 作为编程引擎。

![Momentum 中文工作台，左侧显示项目、Mlin 和 Squad 入口](assets/screenshots/momentum-workspace-zh-CN.png)

## 下载与升级

下载与操作系统匹配的安装包。[GitHub Releases](https://github.com/FBxiaomo/Momentum/releases/latest)

| 平台 | 下载格式 |
|---|---|
| Windows x64 | `.exe` 安装版、`.zip` 免安装版 |
| macOS Apple Silicon | `.dmg` |
| Linux x64 | `.AppImage`、`.deb`、`.tar.gz` |

已安装的桌面版可从设置的「关于与更新」入口检查版本。Windows ZIP 免安装版和 Linux 可以从发布页手动下载新版。完整版本以 GitHub 上的公开 Release 为准。支持[界面补丁](docs/ui-patches.md)的桌面版还会在后台下载与当前版本匹配的签名资源，等窗口空闲时刷新。生效的补丁号显示在版本号旁。

## 快速开始

1. 在首次设置中接入模型供应商。按供应商要求使用 API Key 或浏览器授权，也可以接入兼容 OpenAI 或 Anthropic 的自定义接口。模型费用由所接入的供应商收取。
2. 新建项目或打开已有目录。直接在会话里描述目标，或通过项目引导明确功能、视觉方向和交付方式。
3. 在聊天中查看结果，展开工具执行记录，打开生成的文件，或在运行面板启动已配置的项目脚本。

## 工作台能做什么

- **项目与交付**。在同一项目中维护多个会话，使用文件树、编辑器和运行面板。可本地预览静态 HTML 原型，并从聊天卡片打开交付文件或定位到所在目录。
- **项目 Agent 协作**。与 Mint 确认需求和推进任务，按需委派 Builder、Evaluator 或自定义角色。可以在会话中跟踪执行与验收进度。
- **[Squad 群聊](docs/squad.md)**。单独提问或邀请全员，选择只讨论、智能协作或交叉复核。成员可以并行核对文件、分工执行并根据异议修正结果。协作现场能查看进度、文件操作和复核记录。
- **Mlin**。在独立窗口继续不同主题，安排一次性定时任务，或在设置中扫码连接微信，从手机私聊续接 Mlin 主会话。
- **模型与扩展**。按会话选择模型，按供应商设置并发与重试策略，按需接入 MCP、Agent Skills、联网搜索和独立视觉模型。
- **桌面通知**。为轮次完成、权限请求和 Agent 提问分别设置提醒，也可以选择提示音。
- **手机连接**。在同一局域网内将手机 App 或手机浏览器与桌面端配对，从手机继续项目会话、回答提问和查看进度。

## 数据与权限

项目文件保存在项目目录。应用设置、会话和供应商凭据默认保存在 `~/.momentum/`。所选模型供应商会接收完成任务所需的消息和上下文。[隐私与数据处理](PRIVACY.md)

在聊天输入区可按会话选择**标准**（默认在沙盒中运行命令）、**自动**（不启用沙盒，由 AI 审查敏感操作）或**完全**（不启用沙盒，可读写工作区外的文件）。原有只读会话在切换模式前仍保持只读。在对话中要求「只读」或「不联网」可以指导模型，但不会强制限制工具权限。

从应用中移除项目会清除应用内记录和对话，项目文件夹保留在磁盘上。

## 从源码运行

开发环境使用 Node.js 22。桌面端基于 Electron、React 和 TypeScript。

```bash
git clone https://github.com/FBxiaomo/Momentum.git
cd Momentum
node scripts/install-deps.cjs
npm run dev
```

Windows 源码开发可运行 `node scripts/prepare-windows-runtime.cjs --arch x64` 准备内置运行资源。ARM64 使用 `--arch arm64`。

| 命令 | 用途 |
|---|---|
| `npm run typecheck` | 检查主进程、预加载和渲染层类型 |
| `npm run lint` | 运行代码与项目一致性检查 |
| `npm test` | 运行 Vitest 测试 |
| `npm run build:ci` | 构建并打包当前平台 |

版本变化见[更新日志](CHANGELOG.md)。问题反馈和功能建议可提交到 [GitHub Issues](https://github.com/FBxiaomo/Momentum/issues)。项目使用 [GPL-3.0-or-later 许可证](LICENSE)。
