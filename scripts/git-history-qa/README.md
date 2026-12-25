# Git 图与 Worktree：离线端到端测试

这里的截图由生产组件 `ProjectWorktreeAction → GitHistory`、生产 preload 与本地项目历史 IPC 生成。只把工作区标识解析成独立测试仓库；不会打开用户的会话、联网拉取或往用户仓库添加分支。依赖沿用工作树已有的 Node / esbuild / Electron 和系统 Git，不需要另装浏览器、SDK 或模拟器。

## 小仓库正确性

`node scripts/git-history-qa/run.mjs`

覆盖分叉与合并、同一提交上的多个工作树、工作目录变更、键盘导航、640px 窄窗和不同项目 ID 的访问隔离。

## 可复现压力测试

1. 在要测的代码版本上运行 `node scripts/git-history-qa/scale.mjs new before`，记下输出的 `RUN_DIR`。
2. 切换到优化后的**代码版本**（不动临时仓），运行 `node scripts/git-history-qa/scale.mjs "<RUN_DIR>" after`。不想切代码时也可传第四个参数：从已有的小仓 QA 产出目录复制该版本的五个 bundle/入口文件。该目录须来自受信任的本地构建。
3. `node scripts/git-history-qa/scale-tail.cjs "<RUN_DIR>" after` 逐条比对两个测试仓的最后一页与真的 `git rev-list`，不是截图测试。
4. `node scripts/git-history-qa/scale-summary.mjs "<RUN_DIR>"` 打印每种规模、版本和样本量的摘要。原始样本和图片留在输出目录。不要在前后版本之一单独打开调试器、并发测试或定时安装依赖。纵向比较使用同版本 Electron 和同一主机，尽量保持功耗模式一致。

**构造的数据。** 100 与 200 条本地分支分别对应 2,100 与 5,200 个真实提交。每条分支的 tip SHA 都不同；历史包含首亲本合并、长分支名、单次 1,200 文件变更、同一 HEAD 的三个工作目录。用 fast-import 写入真实 Git 对象，复用小文件内容，测试的是引用、提交图和文件条目数量，不代表 GB 级二进制素材吞吐。

**口径。** 每个规模、每个版本新建三次隔离的 1380×780 软件渲染 Electron 窗口。打开时间 = 点击真实入口至提交图与 HEAD 文件详情均就绪（不是启动应用或只画出骨架的时间）。每轮向历史更早处翻 7 次，直到覆盖 384 条；翻页时间 = 点击至该页提交可用，并不等于 Git 命令自身时间。首屏平移+缩放阶段 100 个动画帧样本/轮，每轮6次缩放，3轮共300个间隔、18次缩放。另在深页独立记录平移统计，剔除同时主动等待额外一帧的缩放采样。IPC 字节统计是 `project:history` 的返回对象转为 UTF‑8 JSON 后的长度，并非 Electron 序列化在线路上的实测字节。DOM 包含当前弹窗子树；图节点是实际挂载的提交按钮，并非仓库提交数量。远端跟踪引用是读取本机上已有的记录，不做联网 fetch。

**边界。** 这些是隔离用户入口实测，不是完整发布包启动、GPU 转场或真机屏幕刷新率。三次运行不宜把个位数毫秒波动解读成普遍提速。大仓库只有合成历史，不含真实团队的插件、网络文件系统或杀毒环境。详情先挂载24项、可逐批展开，服务仍保留原来的240项上限和真实总数。
## 低内存图面验收（Windows，可选）
使用现有 Electron、Git、Node 和 PowerShell；不需要安装驱动、分配大块内存、修改系统设置或启动用户的日常 Momentum 窗口。

1. 在更改前设置 `$env:GH_QA_LOW_MEMORY='1'`，运行 `node scripts/git-history-qa/scale.mjs new baseline`，保留输出的临时目录。更改后在同一临时目录运行 `node scripts/git-history-qa/scale.mjs "<RunDir>" optimized`。两次使用相同的真 Git 仓库，不能把修改后的代码记为基线。
2. 对这两个已构建的测试包分别执行 `./scripts/git-history-qa/low-memory-job.ps1 -RunDir "<RunDir>" -Variant baseline` 和相同命令的 `-Variant optimized`。默认 200 分支、整个测试进程树提交内存上限 1024 MiB，同时设置 V8 老生代预算 96 MiB。脚本只把新建的无交互 PowerShell 及其后代放入 Job，记录系统查询到的上限、进程总数、聚合峰值和退出码。不要在日常桌面进程上施加限制。
3. 运行 `node scripts/git-history-qa/low-memory-report.mjs "<RunDir>"` 得到 comparison.json。每轮记录 100 次 rAF 平移/缩放采样期间图面实际更新次数（SVG viewBox 变化的回调批次）、帧间隔与长任务，打开/翻页延迟、渲染器工作集/JS 堆；后台软件渲染数据不能当作屏幕 FPS，更不能当成 2 GB 物理整机兼容认证。
4. 额外验收：备份同条件的 `200-raw.json` 和 `200-job.json` 后，设置 `$env:GH_QA_VERIFY_ANCHOR='1'` 并单独运行优化包的 Job 脚本。验证窄窗远离所选提交时的中心缩放、真实鼠标空白区拖动、手势无 Git IPC，并生成窄窗截图。**不要把额外验收的内存峰值与没有这些操作的基线比较**。若只需更新 QA bundle，可以设置 `GH_QA_BUILD_ONLY=1` 后执行 scale.mjs，不复跑全套脚本。

### 适用范围
这些数字只反映独立 Electron 窗口里运行的生产版本历史组件、真实 Git IPC 及本地 Git 仓库，不包含全应用的聊天、工具、渲染供应商占用。隐藏的普通 BrowserWindow 在本次 Windows 环境没有持续产出动画帧；不可用它冒充桌面真实刷新率。离屏软件渲染会产生图像缓冲，其 Job 峰值必须单列，不是整台电脑用量。
