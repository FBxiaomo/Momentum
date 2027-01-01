[简体中文](README.md)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/appicon-dark.png" />
    <img src="assets/appicon-light.png" width="128" alt="Momentum" />
  </picture>
</p>

<h1 align="center">Momentum</h1>

<p align="center">An open-source desktop AI coding workspace powered by Pi Coding Agent</p>

<p align="center"><a href="https://fbxiaomo.github.io/Momentum/">Website</a> · <a href="https://fbxiaomo.github.io/Momentum/download.html">Download</a></p>

<p align="center">
  <a href="https://github.com/FBxiaomo/Momentum/releases/latest"><img src="https://img.shields.io/github/v/release/FBxiaomo/Momentum?style=flat-square&amp;color=16a34a" alt="Latest public release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-green?style=flat-square" alt="GPL-3.0-or-later license" /></a>
</p>

Momentum brings project files, AI conversations, run commands, and deliverables into one desktop workspace. Open an existing codebase to get started, or create a project and try an interactive prototype before implementing it. The interface is available in English and Simplified Chinese. [Pi Coding Agent](https://github.com/earendil-works/pi)

![Momentum in English, with Projects, Mlin, and Squad in the sidebar](assets/screenshots/momentum-workspace-en.png)

## Download and update

Download the package for your operating system. [GitHub Releases](https://github.com/FBxiaomo/Momentum/releases/latest)

| Platform | Package |
|---|---|
| Windows x64 | `.exe` installer or portable `.zip` |
| macOS Apple Silicon | `.dmg` |
| Linux x64 | `.AppImage`, `.deb`, or `.tar.gz` |

To check for updates, open **About & updates** in Settings. Windows portable ZIP and Linux users can download new builds from the release page. Full versions come from GitHub Releases. Desktop builds with [UI patch support](docs/ui-patches.md) also download signed assets for the installed version and refresh idle windows. The active patch number appears beside the version.

## Quick start

1. Add a model provider during setup. Use an API key or browser sign-in as supported by the provider, or add a custom OpenAI- or Anthropic-compatible endpoint. Model usage is billed by the provider you connect.
2. Create a project or open an existing folder. Describe your goal in chat or use the project guide to define features, visual direction, and delivery requirements.
3. Review the response and tool activity, open generated files, or launch a configured project script from the Run panel.

## What you can do

- **Projects and deliverables.** Keep multiple conversations for a project and work with the file tree, editor, and Run panel. Preview static HTML prototypes locally and open delivered files or reveal their folders from chat cards.
- **Project agents.** Work with Mint to define and advance tasks. Delegate implementation or review to Builder, Evaluator, or custom roles, and follow their progress in the conversation.
- **Squad group chat.** Ask one member or invite the team. Choose discussion, automatic collaboration, or a cross-check. Members can inspect files in parallel and revise work after review. Squad Live shows each stage, file activity, and outstanding checks.
- **Mlin.** Continue separate topics in its own window, schedule one-time tasks, or connect WeChat by QR code in Settings and continue Mlin’s main conversation in a private chat.
- **Models and tools.** Select models per conversation, configure provider concurrency and retries, and connect MCP, Agent Skills, web search, and a separate vision model as needed.
- **Desktop notifications.** Configure alerts for completed turns, permission requests, and questions from an agent, and choose a notification sound.
- **Mobile access.** Pair the mobile app or a phone browser with the desktop over the local network to continue project chats, answer questions, and follow progress.

## Data and permissions

Project files are stored in the project folder. Settings, conversations, and provider credentials are stored in `~/.momentum/` by default. The selected model provider receives the messages and context needed for the task. [Privacy and data handling](PRIVACY.md)

Choose a permission mode in the chat input for each session. **Standard** runs commands in a sandbox by default. **Auto** runs without a sandbox and uses AI to review sensitive actions. **Full** runs without a sandbox and allows access to files outside the workspace. Existing read-only sessions keep their restrictions until you switch modes. Asking the model to only read files or avoid network access guides its behavior without changing tool permissions.

Removing a project from the app clears its app records and conversations while keeping the folder on disk.

## Run from source

The development environment uses Node.js 22. The desktop app is built with Electron, React, and TypeScript.

```bash
git clone https://github.com/FBxiaomo/Momentum.git
cd Momentum
node scripts/install-deps.cjs
npm run dev
```

For Windows development, run `node scripts/prepare-windows-runtime.cjs --arch x64` to prepare the bundled runtime resources. Use `--arch arm64` on ARM64.

| Command | Purpose |
|---|---|
| `npm run typecheck` | Type-check the main process, preload, and renderer |
| `npm run lint` | Run lint and repository consistency checks |
| `npm test` | Run the Vitest suite |
| `npm run build:ci` | Build and package for the current platform |

See the [changelog](CHANGELOG.md) for version history. Report bugs and suggest features in [GitHub Issues](https://github.com/FBxiaomo/Momentum/issues). Momentum is licensed under the [GPL-3.0-or-later License](LICENSE).
