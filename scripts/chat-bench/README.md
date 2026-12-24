# 聊天渲染基准
在仓库根目录执行，只需已安装项目依赖，不必启动 Momentum。使用独立临时 Electron 配置，禁用网络并提供合成会话，不访问真实用户资料、模型或工具。

```sh
node scripts/chat-bench/run.mjs 2000
node scripts/chat-bench/run.mjs 10000
node scripts/chat-bench/run.mjs 10000 tools
node scripts/chat-bench/run.mjs 2000 cadence
```

- `cadence` 每 9 帧追加一批中文，交替使用连续正文和换段，共 24 批。按帧读取 DOM 文字，统计文字变化间隔 `gapMs` 及每次新增字符数 `charsPerChange`，校验顺序和最终内容。对比时保持 60 Hz 并开启动画。这个指标不代表模型延迟或物理屏幕刷新时间。
- 默认场景保留原来的 130 帧推进：同步更新含思考和正文的消息，再输入文本，强制读布局。跳过预热 10 帧。
- `tools`：150 帧；累积 stdout 与逐段增长的 Markdown 表格，每 8 帧更新工具状态，同时输入文字。使用正常 React 调度而非 flushSync。额外验证最后一张表可见、草稿完整、读历史时输出和回合结束不拉回底部、点击提醒可回到底部。
- `frameMs` 是相邻 requestAnimationFrame 的间隔；60Hz 下约 16.7ms，33.3ms 表示隔一帧。两个场景的 `inputMs` 和 `streamMs` 是各自的同步处理区间，不是从 OS 按键到屏幕、也不是模型首字耗时。仅在同场景、相同行数下比较。
- `longTasks`（tools）计入浏览器报告的 50ms 及以上长任务。帧掉到 30fps 不一定触发长任务。`tailGap` 是消息尾与滚动视口底部之间的像素差；正确贴底应接近 0。
- 负载从 renderer store 起步，不含主进程 IPC、真实网络或模型速度，也不是对 Kimi Code 的同机跑分。固定同台电脑、刷新率、电源模式，停止竞争负载，重复采样后再比较。

## xMo 待机行为回归（不是性能跑分）

```sh
node scripts/chat-bench/run-xmo-idle.mjs
```

独立 Electron 中挂载真实 WorkspaceChatPanel，使用本地合成会话与工具状态事件。验证静置期无运行中的待机动画、28px 头像布局保持、思考/工具动作优先、完成后恢复待机、鼠标响应、Lite 档及隐藏/非活跃会话停播。不会连接模型或读真实会话。
