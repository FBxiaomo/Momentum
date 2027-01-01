# Privacy & Data Handling / 隐私与数据处理

[English](#english) · [简体中文](#简体中文)

---

## English

Momentum is a local-first desktop application. It has no account system, no telemetry, and no cloud
service operated by the project. However, Momentum is an AI coding agent: to answer your request it
must send content to an AI provider **that you configure yourself**. This document states exactly
what leaves your machine, what stays local, what the agent is allowed to do, and how credentials are
stored.

### 1. What stays on your machine

Squad stores messages, member and model choices, workspace identifiers, permission modes, operation summaries (including file paths or command descriptions) and usage records in `squad/local.sqlite` in the app data directory. Existing assignment records and deliveries remain there. Provider credentials stay in their existing credential store. Provider icons are bundled with the app. Matching an icon uses the preset, hostname or configured name locally.

Project budgets, the latest 100 delegation metrics per project and copies of files you add to Deliverables are stored locally under `workbench/` in the app data directory. Deleting a snapshot leaves the original file intact. Adding a version does not upload the file.

| Location | Contents |
| --- | --- |
| `~/.momentum/` | App settings, project list, provider/model configuration, sessions, skills, logs, per-project runtimes |
| `<project>/.momentum/` | Project configuration, rule files, accumulated experience notes, task list |
| `<project>/` (your own files) | All project source code and assets |

There is no server-side storage, no cloud sync, and no account. Sessions and project data are never
uploaded to the project's own infrastructure — the project operates none.

### 2. What leaves your machine

#### 2.1 AI provider (required — configured by you)

On Windows, Computer Use asks for local confirmation for each inspection, button press or text entry. Visible control names and results may be sent to the model. Review the target and content before approving. Keep sensitive windows closed and never provide secrets for form filling. Deep Research submits multiple queries to the configured search service.

Every model call goes directly from your machine to the endpoint of the provider you selected
(Anthropic, OpenAI, DeepSeek, Google Gemini, OpenRouter, or a custom OpenAI/Anthropic-compatible
endpoint you enter). The project never proxies or relays these requests, and never receives a copy.

A request may include:

- your messages and the system prompts / agent templates in effect;
- **tool results** — this includes files the agent read, command output, search results and web pages it fetched;
- project context injected into the conversation, such as rule files, accumulated experience notes and skill text;
- **images** you attach or that are read through the image channel, encoded as base64;
- ordinary request metadata (model name, token limits, etc.).

In other words: **whatever the agent reads in order to work may be transmitted to the provider.**
Which files and commands it may touch is governed by the permission mode (§4). Some providers offer
an "account login" (browser OAuth) flow; in that case the authorization happens in your browser with
that provider directly.

Images may also go to a second destination: if you enable the image-description channel by filling
in a vision API key, the images it reads are sent to the **image endpoint you configure — Alibaba
Cloud DashScope (`https://dashscope.aliyuncs.com`) by default** — not to the provider above.
Clearing that key disables the channel.

#### 2.2 Web search & page fetching (optional)

Search queries and page URLs go to the providers you select under Web access. Search supports
Tavily, DeepSeek, Baidu Qianfan and Volcano Doubao. Page extraction supports Tavily, DeepSeek and
Volcano Doubao. Results enter the model context. If Tavily extraction fails, Momentum may request
the page from your machine, which exposes your IP address to the target site.

Voice input sends the recording to DeepSeek after you stop recording. The result goes into the
chat draft. Prompt refinement sends the draft text to the selected model and applies the result
if the draft still matches the submitted text.

#### 2.3 MCP servers (optional — configured by you)

If you add Model Context Protocol servers, tool calls are sent to those servers, and their results
enter the model context. Their parameters come from the conversation and may contain file contents.

#### 2.4 Update checks and downloads

The desktop app checks GitHub Releases for updates and can use the Momentum site as a fallback.
Desktop builds with UI patches enabled also request a signed manifest and changed assets from
raw.githubusercontent.com or GH-Proxy. Requests reveal the IP address, installed desktop version,
its release channel and requested asset hashes. They contain no chat messages or project paths.
Android checks when you request an update or enable checks on startup. The phone reads public
release metadata from GitHub or the Momentum site. Downloads go to GitHub or, if selected, GH-Proxy.
The chosen service receives the network request, including your IP address and the requested file.
Android installation requires your confirmation. Installing a skill from a URL also fetches that
repository from GitHub/GitLab/Gitee.

When the agent's built-in file-search tools run on a machine without `ripgrep`/`fd`, those binaries
are downloaded from GitHub Releases.

#### 2.5 Paired phones and device transfers

Project transfer and local phone connections use the local network. The Android app can also use a
configured relay. The relay forwards encrypted messages and observes connection addresses, timing
and transfer sizes. A paired phone can view accessible projects, read conversations and send
messages and attachments. Recent text is cached in memory per connection. When you turn on task
notifications, the phone checks the state of active work and can keep the messaging connection
active in the background. System notifications contain status but omit project names and messages.

A separate desktop confirmation permits Mlin chat for up to 15 minutes on that connection.
Phone messages go to the desktop Mlin primary conversation and its configured model provider.
Replies may reflect earlier context. The phone does not request a transcript of other channels.
A document grant lets the phone request the selected document names and text until it expires or
is revoked. The Android app clears displayed document text when it goes into the background.

#### 2.6 Sandboxed commands

Development tools such as npm, pip, cargo and Git may contact package registries and code hosts.
In Standard mode, the sandbox limits outbound requests to allowed domains. This limit applies to
sandboxed commands only.

#### 2.7 Squad group chat

By default, only the first member receives your message. Mention members or call one by name to choose the recipients, or use @all to include everyone. Each recipient can receive up to six recent exchanges for their model connection in the same workspace, including failed requests, operation summaries and any message you explicitly quote. New members may see previous questions explicitly addressed to everyone. Public replies and verified relative paths of written files can be shared across participating providers.

Recognized requests for existing files are handled locally. Squad checks names and file metadata in the selected workspace and saves file cards with the conversation. Preview opens supported files in the system's associated application. Web pages may load external resources.

If a model reaches its output limit, Squad may make up to two additional requests to the same model per reply, including the current exchange and any tool results. These requests may incur charges. If the reply still ends at the limit, available text is saved locally and marked incomplete. It can be included in that member's recent exchanges. Other members receive the partial reply only if you quote it.

A single recipient can use tools directly. With multiple recipients, participants receive the selected names, model information, public discussion and operation types and statuses. The coordinator can consult members, assign work and request one revision. Each assigned member can use the selected permissions in turn. The coordinator can inspect files during review. Tool users' providers receive the selected directory path, permission mode and their own tool results, which may include file contents and command output. Members may repeat these in public replies. The initial folder is Squad's own folder under the default project directory. Permitted changes affect a selected project directly.

During a reply, Enter sends a correction to the current participants, or to the participants you mention. The model receives the update on its next request. The clock button queues a follow-up. Questions, revisions and steering may trigger additional paid requests. Corrections, queued messages and their receipt status are stored locally. A directed message can be reflected in a public reply. Stopping cancels pending delivery and does not undo operations already started.

Group chat follows the permission rules below. Stopping prevents further steps but cannot undo completed operations, retract data already sent or reverse charges. Group chat does not send assignment notifications to Mlin or WeChat.

### 3. What Momentum does NOT do

- No telemetry, analytics or crash reporting is sent anywhere.
- No account, no sign-in to the project, no cloud sync of projects or sessions.
- No advertising or data sale — the project has no server that could do so.

### 4. Agent capabilities and permission modes

Choose a mode in each session's chat input. All three allow file edits and commands.

| Mode | File access and commands | Review and network access |
| --- | --- | --- |
| **Standard** (default) | File tools limit writes to the workspace, development runtime and permitted temporary directories. Commands run in a sandbox by default. | File tools reject out-of-scope writes without asking for approval. Sandboxed commands use a domain allow-list. |
| **Auto** | Runs without a sandbox. Sensitive actions such as writing outside the workspace can proceed after approval. | AI reviews sensitive actions. Unapproved actions are blocked. Commands can access the network without the sandbox allow-list. |
| **Full** | Runs without a sandbox and can access files outside the workspace, including sensitive credentials. | The desktop menu asks for confirmation when switching to Full. Commands run without automatic permission review or the sandbox allow-list. |

In Auto mode, review requests to your default model provider can include your current goal, recent tool
activity, the workspace path and proposed tool arguments, including commands.

Some browser and container commands can run outside the sandbox in Standard mode. Linux users can
also disable the sandbox. In every mode, Momentum checks for known dangerous operations such as
privilege escalation and changes to system files before execution. These checks alone cannot isolate a process.

Existing read-only sessions retain their tool restrictions until you switch modes. If your default was
read-only, switching one session leaves that default in place. You can change it in Settings.
Model requests can still send context to your provider.

### 5. Credential storage

- **AI provider API keys and account (OAuth) tokens** — stored in plain text under `~/.momentum/`
  (`em-settings.json`, `agent/auth.json`). This is a deliberate choice, consistent with most
  comparable developer tools (`.npmrc`, `git-credentials`, `~/.aws/credentials`,
  VS Code `settings.json`): OS keychain encryption primarily protects a file that has *left* the
  machine, while any local process running as your user can decrypt it anyway.
- **MCP OAuth credentials** — encrypted with Electron `safeStorage` (Windows DPAPI / macOS Keychain /
  Linux libsecret) in `~/.momentum/mcp-oauth.json`. On the rare Linux setups without an available
  keyring, storage falls back to plain text and a warning is logged.

**Keep `~/.momentum/` private.** Anyone who can read that directory can read your provider credentials.
Credentials the agent reads may enter the model context. In Standard mode, file tools block direct
reads of protected credential paths.

### 6. Your controls

- Choose the provider, endpoint and model — or use a local/self-hosted OpenAI-compatible endpoint so
  that no data leaves your machine.
- Clear an API key to disable the corresponding ability (web search, vision) entirely.
- You can ask the agent to only read files or avoid network access. A prompt does not enforce these restrictions or change tool permissions.
- Delete `~/.momentum/` and `<project>/.momentum/` to remove all local application data.
- Momentum is licensed under GPL-3.0-or-later — the network behaviour described here can be verified in the source.

### 7. Contact

Questions or corrections: open an issue at
<https://github.com/FBxiaomo/Momentum/issues>.

---

## 简体中文

Momentum 是**本地优先**的桌面应用：没有账号体系、没有遥测、没有项目方运营的云服务。但它是一个 AI
编程 Agent——为了回答你的请求，**它必须把你配置的 AI 供应商能读懂的内容发给那家供应商**。本文说明
哪些数据会离开本机、哪些留在本机、Agent 被允许做什么，以及凭据是怎么存的。

### 1. 留在本机的数据

Squad 将群聊消息、成员与模型选择、工作目录标识、权限档位、操作摘要（含文件路径或命令说明）和用量保存在应用数据目录的 `squad/local.sqlite`。已有委派记录和交付文件仍保留在本机。供应商凭据继续由原有凭据存储管理。供应商图标随应用提供，根据预设、主机名或配置名称在本地匹配。

项目预算、每个项目最近 100 条委派统计和手动添加的交付物副本保存在应用数据目录的 `workbench/` 下。添加版本不会上传文件，删除快照会保留原文件。

| 位置 | 内容 |
| --- | --- |
| `~/.momentum/` | 应用设置、项目列表、供应商与模型配置、会话、skill、日志、项目专属运行区 |
| `<项目>/.momentum/` | 项目配置、规则文件、经验沉淀、任务清单 |
| `<项目>/`（你自己的文件） | 全部项目源码与资源 |

没有服务端存储、没有云同步、没有账号；会话与项目数据不会上传到项目方的任何设施——项目方没有这类设施。

### 2. 会离开本机的数据

#### 2.1 AI 供应商（必需，由你配置）

Windows 电脑操作每次查看控件、点击按钮或填写文本前都需要本机确认。可见控件名称和操作结果可能发送给模型，请核对目标和操作内容，关闭敏感窗口，避免委托填写密码等秘密信息。深度研究会将多个检索问题提交给配置的搜索服务。

每次模型调用都由本机**直连**你选定的供应商端点（Anthropic、OpenAI、DeepSeek、Google Gemini、
OpenRouter，或你自己填的 OpenAI / Anthropic 兼容接口）。项目方不代理、不中转、也拿不到副本。

一次请求可能包含：

- 你发的消息，以及生效中的系统提示词 / Agent 模板；
- **工具的执行结果**——包括 Agent 读到的文件内容、命令输出、检索到的资料与抓回的网页正文；
- 注入会话的项目上下文，如规则文件、经验沉淀与 skill 文本；
- 你附加的图片、或经图片通道读取的图片（以 base64 编码）；
- 常规请求元数据（模型名、token 上限等）。

换言之：**Agent 为了干活而读到的内容，都可能被发送给供应商。** 它能碰哪些文件、能不能执行命令，
由权限模式约束（见 §4）。部分供应商提供「账号登录」（浏览器 OAuth），授权过程在你的浏览器与该
供应商之间直接完成。

图片还可能有第二个去处：若你填入视觉 API Key 启用「图片识别」通道，它读取的图片会发往**你配置的图片
识别端点——默认是阿里云 DashScope（`https://dashscope.aliyuncs.com`）**，而不是上面这家模型供应商；
清空该 Key 即停用这条通道。

#### 2.2 联网搜索与网页抓取（可选）

搜索词与待抓取的 URL 会发送给「联网能力」中所选的服务。搜索支持 Tavily、DeepSeek、百度千帆和火山豆包，
正文抓取支持 Tavily、DeepSeek 和火山豆包。结果进入模型上下文。Tavily 抓取失败时，Momentum 可能由本机
访问目标网页，此时目标网站可以看到你的 IP。

语音输入在结束录音后将音频发给 DeepSeek，转写结果填入聊天草稿。提示词优化将草稿文本发给所选模型，
草稿自提交以来未被编辑时才应用返回结果。

#### 2.3 MCP 服务器（可选，由你配置）

若你添加了 MCP 服务器，工具调用会发往这些服务器，其结果进入模型上下文；调用参数来自对话内容，
可能包含文件正文。

#### 2.4 版本更新检查与下载

电脑端通过 GitHub Releases 检查更新，可回退到 Momentum 官网。启用界面补丁的电脑端还会向
raw.githubusercontent.com 或 GH-Proxy 请求签名清单和变更资源。服务方可看到 IP 地址、
已安装版本及其渠道、请求的资源哈希值。补丁请求不包含对话内容或项目路径。Android 默认由你手动检查，
也可以开启启动时检查。版本信息来自 GitHub 或 Momentum 官网。下载安装包时，手机访问 GitHub
或你选择的 GH-Proxy 镜像，服务方会收到网络请求中的 IP 地址与文件名。安装前需由你在系统界面确认。
从 URL 安装 skill 时，也会从 GitHub / GitLab / Gitee 拉取该仓库。

内置的文件搜索工具在缺少 `ripgrep`/`fd` 的机器上，会从 GitHub Releases 下载对应二进制。

#### 2.5 连接手机与跨设备迁移（可选）

跨设备迁移和手机局域网连接在本地网络上进行。Android 还可使用已配置的公网中继。中继转发
加密消息，可观察到连接地址、时间和传输量。配对后的手机可查看获准访问的项目与会话、发送消息和附件。
最近的文字记录在本次连接内暂存于内存。开启任务动态后，手机会查询活动任务的状态，并可在后台维持
跨设备消息连接。系统通知只显示状态，不展示项目名和消息正文。

使用手机端 Mlin 对话需另行在电脑端确认，授权最长 15 分钟，仅在本次连接有效。手机消息会进入
电脑端 Mlin 主会话，并交给已配置的模型服务商处理。回复可能引用之前的上下文，手机不会自动拉取
其他渠道的对话记录。文档按电脑端单独授予的范围读取，授权到期或撤销后不能继续请求。
Android 进入后台时清除已展示的文档正文。

#### 2.6 沙盒内执行的命令

npm、pip、cargo 和 Git 等开发工具可能访问软件源或代码托管服务。标准模式下，沙盒对外部请求按域名白名单放行。该限制仅适用于沙盒内的命令。

#### 2.7 Squad 群聊

默认只有首位成员接收消息。可用 @ 或呼叫昵称指定收件人，或用 @所有人 邀请全体成员。每位收件人还可能收到同一工作目录下该模型线路最近的六轮问答，包括失败的请求、操作摘要以及你主动引用的消息。新成员可能收到此前明确发给全体成员的原始提问。公开答复和已核实的写入文件相对路径可能在参与本轮的供应商之间传递。

识别为索取已有文件的请求在本机处理。Squad 核对所选工作目录中的文件名和文件信息，并随会话保存文件卡片。预览会调用系统关联应用打开支持的文件，网页可能加载外部资源。

模型达到输出上限时，Squad 可携带本轮对话和工具结果向原模型自动续写，每条回复最多追加两次请求，可能产生额外费用。仍因长度限制中断时，已有正文会在本地标记为未完成，可作为该成员的近期问答。只有你主动引用时，其他成员才会收到这段未完成的回复。

单人可以直接使用工具。多人参与时，参与者可收到本轮成员昵称、模型信息、公开讨论、操作类型及状态。负责人可以征询意见、分配工作并要求一次返工。被分配工作的成员依次使用所选权限，负责人在复核时只能查看文件。使用工具的成员所接入的供应商会收到所选目录路径、权限档位和该成员自己的工具结果，其中可能包含文件内容或命令输出。成员可能在公开回复里复述这些信息。群聊起初使用默认项目目录下的 Squad 专属文件夹。选中项目后，获准的修改会直接写入该项目。

回复中按 Enter 可向本轮参与者补充要求，使用 @ 时仅向点名的参与者发送原文。模型在下一次请求时接收更新。时钟按钮可将消息排到本轮之后。提问、返工和插话可能增加付费请求。插话、排队消息及接收状态保存在本机。定向插话的内容可能出现在成员的公开回复中。停止会取消待发送的消息，无法撤销已开始的操作。

群聊遵循下文的权限规则。停止回复可以阻止后续步骤，但无法撤销已完成的操作、已发送的数据或已发生的费用。群聊不会向 Mlin 或微信发送委派提醒。

### 3. Momentum 不做的事

- 不上报遥测、统计或崩溃信息；
- 没有账号、不需要登录项目方、不做项目与会话的云同步；
- 不做广告、不卖数据——项目方没有能这么做的服务器。

### 4. Agent 能力与权限模式

聊天输入区提供三种权限模式，可按会话切换。三种模式都允许编辑文件和运行命令。

| 模式 | 文件与命令 | 审批与网络访问 |
| --- | --- | --- |
| **标准**（默认） | 文件工具的写入范围限于工作区、开发运行区和允许使用的临时目录。命令默认在沙盒内运行。 | 文件工具直接拒绝超范围写入。沙盒内命令按域名白名单联网。 |
| **自动** | 不启用系统沙盒。写入工作区外等敏感操作可在获批后执行。 | AI 审查敏感操作，未获批的操作会被阻止。命令联网不受沙盒域名白名单限制。 |
| **完全** | 不启用系统沙盒。命令可访问工作区外的文件，包括敏感凭据。 | 在桌面端菜单切换到此档前需确认。命令不经过自动权限审查，联网不受沙盒域名白名单限制。 |

在「自动」模式下，默认模型供应商收到的审查请求可能包含当前目标、近期工具调用、工作区路径以及待审的命令等工具参数。

在「标准」模式下，部分浏览器和容器命令可能在沙盒外运行。Linux 用户还可以手动关闭沙盒。所有模式都会在执行前检查已知的提权、修改系统文件等危险操作。单靠这些检查无法隔离进程。

已设为只读的旧会话在切换模式前仍保留原有工具限制。若全局默认值为只读，切换单个会话不会更改该默认值。你可以在设置页单独修改它。模型请求仍可能把上下文发送给供应商。

### 5. 凭据存储

- **AI 供应商的 API Key 与账号（OAuth）凭据**——以**明文**存放在 `~/.momentum/`
  （`em-settings.json`、`agent/auth.json`）。这是有意选择，与多数同类开发工具一致
  （`.npmrc`、`git-credentials`、`~/.aws/credentials`、VS Code `settings.json`）：系统钥匙串加密
  主要防的是「文件离开本机」，而本机同用户下的进程本来就能解密它。
- **MCP 的 OAuth 凭据**——用 Electron `safeStorage`（Windows DPAPI / macOS 钥匙串 / Linux libsecret）
  加密后存于 `~/.momentum/mcp-oauth.json`；极少数没有可用钥匙串的 Linux 环境会降级为明文并打印告警。

**请把 `~/.momentum/` 当成私密目录。** 能读该目录的人就能读走你的供应商凭据。Agent 读到的凭据可能进入模型上下文。在「标准」模式下，文件工具会拦截对受保护凭据路径的直接读取。

### 6. 你可以怎么控制

- 自选供应商、端点与模型；也可以填本地 / 自建 OpenAI 兼容端点，让数据不出本机。
- 清空某个 Key 即彻底停用对应能力（联网搜索、视觉识图）。
- 可以在对话中要求 Agent「只读」或「不联网」。提示词不会强制执行这些限制，也不会改变工具权限。
- 删除 `~/.momentum/` 与 `<项目>/.momentum/` 即清除全部本地应用数据。
- 本项目以 GPL-3.0-or-later（第 3 版或更高版本）协议开源——上面描述的联网行为都可以在源码里核对。

### 7. 联系方式

问题或更正：到 <https://github.com/FBxiaomo/Momentum/issues> 提 issue。
