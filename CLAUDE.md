# Momentum

本文件是 Momentum 项目的通用协作与工程规则，供开发者和 AI 编码助手使用。规则自包含，不依赖平台私有存储或本机文档。

## 项目概览

- **产品**：Electron 桌面应用，让用户通过图形界面管理项目、采集需求，并与 AI 对话驱动开发。
- **核心能力**：项目管理、需求采集、AI 会话、Builder/Evaluator 多 Agent 协作。
- **AI 引擎**：`pi-coding-agent`，通过 `createAgentSession()` 建立长生命周期会话并订阅事件流，不以 CLI spawn 作为会话实现。
- **主进程服务**：agent-service、project-service、file-service、skill-service、mcp-service、upload-cache、agent-templates、system-prompt-manager。
- **前端状态**：project-status、task、tab、settings、workspace、chat-actions 等领域 store。
- **数据位置**：全局数据默认在 `~/.momentum/`，可用 `MOMENTUM_HOME` 覆盖；项目级数据在 `<project>/.momentum/`。
- **版本规则**：Momentum 使用独立 SemVer，不跟随 Pi Coding Agent 的版本号。
- **文档规则**：项目文档按需放在 `docs/`；公开文档只写可公开内容，本地私有资料不入库。修改系统提示词时查看 `app/shared/prompts.ts` 与 `app/main/services/prompt-sections.ts`，构建入口以 `package.json` 和 `scripts/` 为准。

---

# 一、行为准则

## 1.1 行动与授权

1. **先理解再执行**：核实目标、对象、范围和现状。已明确授权的工作直接规划、执行、验证并报告；用户只要求分析时不改代码。
2. **不私自扩展**：不添加未要求的功能、配置或抽象。动作范围匹配实际请求，新范围重新评估。
3. **先查证再采用方案**：框架、库和工具以项目锁定版本的官方文档、迁移指南和源码为准；系统级行为以目标系统版本的官方文档为准。查不到的结论明确标注不确定，不把记忆当证据。
4. **最小改动**：只修改完成任务所需的内容，不顺手重构、改名或格式化无关代码。因本次改动产生的无用 import、变量和函数应一并清理。
5. **简单优先**：复用现有实现，避免重复代码、一次性抽象和不可能的边界分支。新功能优先独立封装，由现有页面或服务引用。
6. **关键歧义才询问**：能从上下文、代码和现有约定确定的内容自行查证；只有影响结果的用户意图、授权或业务取舍无法确定时才提问，并给出推荐与影响。
7. **删除与不可逆操作先确认**：删除文件、功能或数据前列出对象与影响；不可恢复数据、覆盖未保存内容或扩大批量范围须取得明确授权。已授权的局部替换不重复确认。
8. **谨慎执行用户命令**：执行前检查语法、变量展开、编码和危险操作；发现问题先给出修正版。
9. **不主动运行程序**：代码完成后按改动类型执行 lint、typecheck 或必要测试；不主动启动应用或打包，除非任务明确要求。
10. **发现潜在问题先评估**：局部、可逆、不改变既有语义且有明确收益的修复可顺手完成；涉及取舍、额外依赖或行为变化时先说明。
11. **保护既有数据**：修改持久化结构、缓存键或 ID 规则时，明确旧数据的兼容、迁移和失败恢复方式。迁移、清表和批量改数据前先备份。
12. **子 Agent 边界**：任务型子 Agent 按任务描述执行，不直接等待用户确认；疑问、卡点和权限缺口写入任务结果。

## 1.2 需求理解与沟通

- 修改前确认位置、现象与目标；新增功能确认位置与目标。用户省略主语时继承最近讨论对象，除非语境明确变化。
- 用户描述视觉效果时，先从用户可见界面确认指代，再定位窗口、容器、组件和样式来源，不让用户判断实现层级。
- 「看看」「排查」「分析」不等于授权修改；需要修改时先说明改动清单和原因。
- 用户给出明确指令时按字面执行；只有用户询问方案时才提供选项。抽象视觉目标应拆成可验证的调整方向。
- 用户反馈与代码或日志矛盾时，将其视为真实线索，优先用日志、复现和差异检查修正自己的判断，不无证据地归因于用户环境。
- 同类问题再次被纠正时，回到用户原话、证据和规则查清失败点，修正并验证，不只当轮改口。

## 1.3 交付报告与语言

- 先回答结果，再列必要证据、限制和未验证范围；不把尝试当完成，不复述冗长操作过程。
- 交付前逐条对照需求，检查数据流、状态流、边界、新旧衔接和意外破坏。lint/build 只证明部分静态条件，不等于完整验收。
- 不虚构功能、保证或量化收益；已知问题在交付前处理或披露。
- 简单结果用短段落，并列内容用列表，操作用编号；当前问题已回答或阻塞已说明即结束。
- 对话使用简体中文，搜索可使用英文，代码命名使用英文，代码注释使用中文。

---

# 二、编码规范

## 2.1 方案选型与代码质量

- 优先采用业界成熟、仍受维护的方案和依赖；版本须与项目兼容，不盲目追新，也不采用已弃用 API。
- 遵循语言、框架当前版本的官方规范和社区最佳实践，解决本次改动引入的编译错误、lint 错误和警告。
- **TypeScript 使用 strict 模式，禁止 `any`**；React 使用函数组件与 Hooks，不使用 class 组件。
- **图标优先使用 SVG**，减少依赖平台渲染差异的 emoji。
- 注释只解释代码无法表达的意图、约束和取舍，不复述代码，不写会失效的行号引用；关键函数级决策应留在对应实现旁。
- `try/catch` 只用于有意义的错误处理、回退或用户反馈；禁止空 catch。本地文件操作失败不应被无意义吞掉。
- 异步路径必须有失败态；需要立即生效的时序值使用 `useRef`，`state` 用于 UI 渲染。
- UI 文案简洁、客观、准确，不写未实现的承诺；控件语义已清楚时不添加冗余说明。
- **Git 提交与推送分离**：任务需要提交时只暂存本任务差异，提交前核对暂存区；只有用户明确要求 push 时才推送，不自动推送。
- 提交信息和 CHANGELOG 客观描述变更。`fix` 用于已发布版本的可复现缺陷；本版开发中的调试与回退使用 `refactor`、`chore` 或 `style`。

## 2.2 任务分级与验证

按影响半径选择投入：

| 级别 | 范围 | 执行方式 |
|---|---|---|
| L0 | 单点值、文案或配置 | 直接修改，做一次匹配验证 |
| L1 | 单文件或位置已明确 | 先读现状，修改并验证 |
| L2 | 跨文件、共享组件、接口或数据模型 | 先查引用与影响面，修改后做验证和回归检查 |
| L3 | 跨模块、新功能、架构调整或需求模糊 | 先澄清关键目标，分阶段实现并逐阶段验证 |

通用要求：

- 冷启动或仅凭印象修改文件前，先读取当前内容；跨文件改动先检查引用点。
- 验证应覆盖实际生效入口。新增或改名的文件、字段、工具、配置项和环境变量，要检查白名单、枚举表、映射表和清单是否同步。
- 测试断言必须能区分改前与改后实现；夹具取值与顺序也是断言的一部分，避免两种实现都能通过的假守护。
- 复杂平台、竞态和进程问题优先使用运行时、框架或标准库原语。
- 长命令按宿主工具能力后台执行并及时收尾，不遗留开发服务器、浏览器或监听进程。

按改动类型选择检查，不默认全跑：

| 改动类型 | 检查 |
|---|---|
| 纯 CSS 色值或间距微调 | 按任务需要做视觉检查 |
| 动效或过渡样式改动 | `npm run check:motion`（修改 `specs.json` 时先执行 `npm run gen:motion`） |
| TS/TSX 逻辑改动 | `npm run lint`，必要时运行相关测试 |
| 修改 `app/shared/prompts.ts` | 额外运行 `npm run build:main`，覆盖模板字符串语法 |
| 有测试覆盖的行为改动 | 运行相关 Vitest 用例 |
| 发布前 | 执行下文的 `release` SOP，完整验证 renderer、main、preload 和本机打包流程 |

## 2.3 排查与修复

- **优先日志和复现**：行为异常时，在关键路径记录实际输入、输出和状态转换，不凭猜测定位。
- **先对比近期改动**：检查 git diff、日志和配置，再查外部因素；结论必须有证据。
- **先归因自身用法**：工具、依赖或上游报错时，先核对本地 schema、类型、版本、配置和 breaking change，不直接断言上游缺陷。
- **按证据修复**：偶发问题保留未验证结论；确认机制缺陷后，从唯一真相源、状态广播、竞态窗口和失败兜底重新梳理。
- **连续修复仍失败要停下**：回退无效改动，说明卡点、已排除项和未验证范围，不带病宣称完成。

## 2.4 模块边界

- 模块不应依赖外部系统的临时内部状态存活，外部故障不应无边界地级联。
- 内部状态只通过明确接口或事件契约发布；多个同类实例的事件、数据和生命周期按实例标识隔离。
- 修改桌面与手机远程协议时，同时核对发送端、桌面转发条件、接收端和会话 ID 隔离。

---

## release 发版 SOP

**Android 发布签名（所有 Agent 必读）**：先读 [固定签名与升级验收](docs/mobile/android-signing.md)，运行只读预检。Android APK 必须复用原证书；云端未签名产物不能直接发布。

在 Momentum 仓库中，“执行 release”“发布 Momentum”或 `/release [版本号]` 表示运行本流程，并授权提交、创建版本标签和推送到项目的 `origin`。用户限定为审查、预演或编写规范时，以该限定为准。默认发布分支为 `main`，用户明确指定时使用指定分支。执行前核对当前分支及 `origin` 是否指向 `FBxiaomo/Momentum`。分支不符或存在无法确定归属的待推送提交时，查清范围后再发版。

### 渠道与编号

- “发布内测”“再发一个内测”“发布内测 X.Y.Z”授权按同一 SOP 提交、创建附注标签并推送，使用 vX.Y.Z-rc.N。下文正式版本格式、提交、日志标题与推送示例中的版本均替换为完整 RC 版本，质量、隐私、三平台附件及应用内自动下载验收保持一致。
- “发版”“发布正式版”默认正式渠道。已在 RC 周期时移除 -rc.N，只要目标未被正式发布就沿用该目标。正式版标为 Latest。RC 必须为公开 Pre-release 且不能成为 Latest。用 gh release view 检查 isPrerelease，同时核对 releases/latest。
- 开始新一轮内部开发时准备 X.Y.Z-rc.1。功能升次版本，修复升补丁，不兼容变更升主版本。沿用未结束的 RC 目标，显式指定优先。运行 node scripts/release-version.cjs rc minor 或 node scripts/release-version.cjs stable minor 推算版本，第二参数可为 patch、minor、major 或目标 X.Y.Z。脚本只读本地和远端标签，不改文件。已有 RC 取最大编号加一，已准备未发布的下一个编号直接沿用。失败重跑同一标签不新增 RC。
- “准备下个开发版本”只同步本地 package.json 与 package-lock.json，不提交、打标签或发布。不要按每次提交递增版本。RC 日志记录相对上一轮测试的变化，正式日志汇总上次正式版以来的最终变化，不漏掉已写入 RC 日志的事项。

### 1. 工作区整理与隐私审查

- 运行 `git status --short --branch --untracked-files=all`，分别核对已暂存、未暂存和未跟踪文件。检查上一次正式标签后的产品变更和本次待推送提交，保留用户已有的无关修改和暂存内容。
- 用明确的文件清单或逐块暂存选定发版差异。自动排除 `temp/`、`*.patch`、本地调试日志、调试副本和私有数据。禁止使用 `git add -A`、`git add .` 或 `git commit -a`。已跟踪或暂存的文件也须逐项核对。若无关的暂存内容无法安全隔离，或待推送历史已经包含应排除的文件，暂停该分支的发布，保留现场。
- 扫描待提交完整差异和即将推送的提交，覆盖新增文件、二进制附件和生成物。检查 API Key、访问令牌、私钥、授权头、连接串、账号资料及含用户目录名的绝对路径（如 `C:\Users\<用户名>\`、`/Users/<用户名>/`、`/home/<用户名>/`）。用环境变量、相对路径或占位符修复属于发布范围的问题。检查报告只记录文件、位置和问题类型。若未发布的提交已包含真实凭据或隐私内容，暂停推送，报告暴露范围；清理历史和凭据轮换须走相应授权。

### 2. 质量门禁

- 对发版候选代码执行 `npm run typecheck` 和 `npm test`。前者覆盖主进程、预加载、渲染层，后者与分支 CI 使用同一 Vitest 测试集。执行 `npm run lint` 对齐 CI 的项目检查，并执行 `npm run build:ci` 在当前平台完成生产构建和打包验证。该构建命令禁用自动发布，其他平台由 GitHub Actions 构建。
- 发现错误时定位根因，在授权范围内修复并重跑失败项，然后复跑完整门禁。保留测试断言、检查范围和失败退出码。环境阻塞、范围外故障或剩余失败均阻止提交、打标签和推送。
- 验证范围须和最终提交一致。工作区含无关变更时，在隔离检出或等效的干净环境验证准备发布的差异，避免依赖未提交内容。发版元数据更新后复核最终候选。若代码或依赖另有变动，重跑门禁。

### 3. 版本号与公开更新日志

- 读取 `package.json` 当前版本和当前分支可达的最近正式 `vX.Y.Z` 标签，结合标签以来的提交与实际待发布差异生成摘要。以用户能感知的最终变化判断升级幅度。不兼容变更升主版本，向后兼容的新功能升次版本，兼容修复升补丁。用户指定版本时采用该版本，仍须校验它符合正式 SemVer、比当前已发布版本更高且本地和远端均未占用对应标签。
- 只在此步同步更新 `package.json` 和 `package-lock.json`。可使用 `npm version <版本号> --no-git-tag-version --ignore-scripts`。核对 `package-lock.json` 的顶层版本及 `packages[""].version` 均与 `package.json` 一致，以及差异中有无意外的依赖变化。若包版本已提前提升，核实它与本次目标一致后直接沿用。
- 将 `CHANGELOG.md` 的 `[Unreleased]` 中属于本次发版的内容整理到顶部最新正式版本段，保留未发布事项。版本标题使用 `## vX.Y.Z - YYYY-MM-DD`，以本次发布日期填写。正文按已有 Added、Changed、Fixed 体例写用户可见的结果，合并开发中的反复调整。对照 `.github/workflows/release.yml` 的提取逻辑，确认该段正文非空且只包含本版要发布的内容。

### 4. 提交、推送与确认

- 提交前以 `git diff --cached --name-status`、`git diff --cached --check` 和实际暂存差异复核文件范围、隐私及版本号。完整门禁通过后，用 `git commit -m "release: prepare Momentum X.Y.Z"` 提交，再用 `git tag -a vX.Y.Z -m "Momentum vX.Y.Z" HEAD` 将附注标签指向该提交。
- 推送前核对远端分支可以快进、远端标签仍未占用、标签确实指向发布提交。用 `git push --atomic origin HEAD:refs/heads/<目标分支> refs/tags/vX.Y.Z:refs/tags/vX.Y.Z` 一次推送指定分支与标签。遇到冲突、权限失败或网络中断时先查远端引用实际状态，保留本地提交。禁止强推、移动或删除已发布标签，也不要推送其他标签。远端同名标签已指向同一提交时，可核对并报告已触发的流水线；如需补跑，使用现有发版工作流的手动入口。
- 推送后按标签和发布提交 SHA 查询 `release.yml` 的推送运行。用 `gh run list --workflow release.yml --commit <SHA> --event push --json databaseId,headBranch,headSha,status,conclusion,url` 找到与本次标签匹配的运行。用 `gh run watch <运行 ID> --exit-status` 跟踪，再用 `gh release view vX.Y.Z --json tagName,isDraft,publishedAt,url` 确认已公开发布。报告版本号、用户可见的更新摘要、提交 SHA、Actions 运行链接及实际状态。流水线失败、未触发或无法查证时报告实际阻塞，已推送标签仅代表发布请求已提交。

---

# 三、项目工程约定

## 3.1 技术栈与启动

- **技术栈**：Electron 43+、React 19、Vite 8、TypeScript 6、Tailwind CSS 4、zustand、`pi-coding-agent`。
- **目标平台**：macOS、Windows、Linux。

```bash
npm run dev          # Vite dev server + Electron 开发模式
npm run build        # 生产构建与打包
npm run lint         # ESLint、TypeScript 及项目一致性检查（含 check:motion）
npm run check:motion # 校验 M3 弹簧 token 同步与动效规范合规性
npm run gen:motion   # 由 motion/specs.json 重新生成 motion/tokens.css
npm run typecheck    # main、preload、renderer 类型检查
npm test             # Vitest
```

## 3.2 文件组织

- `app/main/`：Electron 主进程服务、工具和 IPC handlers。
- `app/preload/`：contextBridge 预加载脚本。
- `app/renderer/`：React + Vite 前端页面、组件和 stores。
- `app/shared/`：主进程与前端共享的类型、提示词和常量。
- `assets/`、`resources/`、`scripts/`：应用素材、运行资源与构建/检查脚本。
- `docs/`：可公开的项目文档、官网页面和公共素材；本地私有资料放在仓库之外，不入库。
- `temp/`：不纳入版本控制的临时产物，按 `logs/`、`screenshots/`、`drafts/`、`tests/` 分类。
- 根目录保留 `CLAUDE.md`、`README.md`、`CHANGELOG.md`、`package.json` 等项目入口文件。

文档优先更新现有文件，不随意新建重复方案。公开文档只写用户可见的客观内容；内部机制、决策和背景不得写入面向用户的发布说明。通用规则变更时同步核对 `template/AGENTS.md` 与系统提示词的实际加载路径。

## 3.3 架构与编码约定

- zustand store 按领域拆分；IPC 通道使用统一领域前缀，如 `project:`、`file:`、`agent:`、`evaluator:`、`settings:`。
- 主进程服务通过依赖注入获取 store 等协作者，避免隐式共享可变单例。
- 文件和模块按职责拆分； hooks 处理逻辑、子组件负责展示、工具函数负责纯计算。
- 围绕 Pi SDK 做扩展时优先使用其已有工具、权限、事件和会话能力；SDK 缺失能力通过官方扩展点接入，不重复造一套平行机制。
- 会话信息只保留一条落盘记录；界面展示优先从既有记录重建，只有没有其他载体的结果才注入新消息。
- 工具描述只描述工具自身的能力、参数和调用契约；角色或流程特有的调用约定放在对应模板，避免同一规则多处漂移。

## 3.4 UI 与色彩规范

- 新页面和组件优先复用现有组件、语义类与设计 token；缺少 token 时先在 `index.css` 定义亮暗两套语义变量，再在组件中使用。
- 新 UI 必须检查圆角、高度、间距、悬停态、聚焦态与现有元素的一致性；视觉微调一次只调整一个变量并验证。
- Momentum 主题色不使用 Tailwind 透明度语法，如 `bg-accent/15`、`border-accent/50`。暗色主题使用独立调色值，应使用 `bg-accent-soft`、`bg-accent-bg` 等语义层。
- Tailwind 内置普通色板可正常使用透明度语法；`accent`、`danger`、`success`、`warning`、`info` 等项目主题色使用语义变量。
- 修改主题色只调整 `index.css` 中对应 CSS 变量，不逐个组件硬编码替换。
- 色彩分层使用 `--color-{name}-{layer}`：`soft` 用于 tinted 背景，`bg` 用于卡片/面板，`subtle` 用于极淡底色，`high` 用于 hover/active，`border` 用于彩色边框。
- 经过 CSS 构建管线的 `.css` 文件只写标准属性，前缀由构建工具补充；不要成对手写标准属性和 `-webkit-` 前缀。React 内联样式、Chromium 专有属性和 Chromium 认可的别名不受此限制。
- 需要浏览器验证时优先使用 Playwright 自带 Chromium；使用系统 Chrome 时必须设置独立 `--user-data-dir`，验证结束在 `finally` 等收尾路径关闭自有进程。

## 3.5 动效规范（Motion Physics System，强制）

Momentum 前端动效统一遵循 Google **Material Design 3 Expressive Motion Physics**，详细选型表与示例见 `design-assets/guides/motion-physics-system.md`。所有新增和修改的 UI 必须遵守以下红线（由 `npm run check:motion` 自动校验，已接入 `npm run lint`）：

- **单一参数源**：弹簧参数统一定义在 `app/renderer/src/motion/specs.json`，通过 `npm run gen:motion` 生成 `app/renderer/src/motion/tokens.css` 与 Android 原生 `MomMotionTokens.kt`，禁止手改生成产物。
- **Android 原生应用**：遵循 `docs/mobile/design-system.md`。使用项目主题、统一圆角与动效原语，保留桌面同源图标、红紫品牌、系统导航/键盘及减少动画行为。不得为磨砂/模糊材质强制提高最低 Android 版本；旧设备提供不依赖高阶 GPU 效果的降级。改动原生动效或交互需运行 Kotlin token 检查、原生交互回归并验证录屏和帧耗时，不能以静态截图代替动态验收。
- **Spatial 与 Effects 严格分离**：位移/缩放/尺寸/圆角等空间属性使用 `--md-spring-spatial-*`（或 `ease-spatial-*` / `motion-spatial-*`）；颜色/透明度/阴影等效果属性使用 `--md-spring-effects-*`（临界阻尼，零过冲）；禁止 `transition: all` 与 `transition-all`。
- **禁止硬编码时长与原生曲线**：禁止在 CSS 过渡/动画和 TSX 类名中写字面量时长（如 `150ms`、`0.2s`、`duration-200`）或原生曲线（`ease-in`/`ease-out`/`ease-in-out`/`cubic-bezier(...)`/`linear`）；仅连续循环装饰动画等合法例外允许在同行或上一行标注 `motion-allow: <原因>` 后豁免。
- **JS 动画与无障碍**：Web Animations API 必须经由 `app/renderer/src/lib/material-motion.ts` 的 `motionAllowed()`、`motionTiming()`、`animateSharedAxis()` 或 `useContainerTransform()` 驱动，尊重 `prefers-reduced-motion: reduce`。
- **优先复用原语**：轨道滑块用 `SelectionIndicator`，开关用 `Toggle`/`.m3-switch`，折叠区用 `.md-fold`/`.chat-fold`，标准入场用 `.motion-drawer-in`/`.motion-card-in`/`.motion-tab-in`/`.motion-toast-in`。

## 3.6 工具、i18n 与落盘影响面

- **新增工具**：`agent-permission-service.ts` 的只读档 `readonlyDenyReason` 是 fail-closed，必须显式声明能力；同步更新 `ChatBlocks.tsx` 的 `TOOL_LABELS`、`toolIconPaths`、`toolDetailLabel`、`isMcp` 和 `chat-utils.ts` 的 `displayToolAction`，并运行 `npm run lint` 与相关测试。
- **新增或修改 i18n 文案**：同步维护语言资源及生成产物，运行 `npm run check:i18n`；不要只改单一语言或只改生成结果。
- **新增全局落盘条目**：运行 `npm run check:em-home`，并将条目登记到 `scripts/check-em-home-paths.mjs` 的 `DECLARED` 表，与 `app/main/services/permission/access-policy.ts` 的对应 `protected*` 清单保持一致。会进入模型上下文或影响后续执行能力的归为 `persistence`，含凭据的归为 `credential`，仅影响本机 UI 的归为 `none` 并写明理由。
- **数据目录**：所有全局路径必须服从 `MOMENTUM_HOME` 覆盖，未设置时才回退到 `~/.momentum/`；项目级状态使用 `<project>/.momentum/`，不得写回旧品牌目录。
- **新增 MCP 配置字段**：同步 `mcp-service.ts` 的 `McpServerConfig`、`vite-env.d.ts` 的 `McpServerCfg` 和 `PluginsTab.tsx` 表单；纳入 `definitionFingerprint` 会使既有确认失配，必须在变更说明中交代。
- **升级或替换 Pi SDK**：确保 `postinstall` 实际执行 `scripts/patch-pi-config.cjs`、`patch-sandbox-runtime.cjs`、`patch-pi-mcp.cjs`；使用 `--ignore-scripts` 安装后须手动执行。确认 Pi 配置目录仍为 `.momentum`，且 `PI_CODING_AGENT_DIR` 指向 Momentum 全局目录下的 `agent`。
- **给模型看的文案**：工具名、参数和「完整」「全部」等承诺必须与实现一致；修改实现时同步核对工具描述、`promptSnippet` 和提示词。

## 3.7 安全约束

- **严格禁止删除项目目录以外的任何用户文件和代码。**
- **严格禁止运行 `rm -rf /`、`chmod 777`、`curl | bash` 等危险命令。**
- **禁止修改 `.git/config`、系统配置和环境变量文件，`.env` 除外；修改 `.env` 仍须在授权范围内。**
- **不要操作 `~/.momentum/` 下由 `MOMENTUM_HOME` 指向位置的用户数据文件。** 测试使用独立临时目录，不读取、改写或清理真实用户数据。
- 出网、凭据和工作区外操作先核实授权与实际边界；命令被拦截时按原因调整，不换写法绕过限制。
- 即使用户开启 bypass 模式，以上约束仍然有效。
