# Squad 验证

在仓库根目录使用已安装的项目依赖。所有样例在隔离目录里运行，无需真实模型凭据。

```sh
node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 app/main/services/squad app/renderer/src/components/squad app/shared/squad app/main/services/__permission-readonly.test.ts
node scripts/squad-qa/run.mjs
node scripts/squad-qa/run.mjs --integration
```

第一个命令覆盖群聊、工作区、成员配置、历史、工具调用和对照实验。第二个命令用 Vite 构建实际 React 组件，在离屏 Electron 窗口中检查交互和排版。界面用固定的本地数据。截图保存在命令打印的 `temp/screenshots/squad-*` 目录。

第三个命令在离屏环境加载真实预加载、IPC、SQLite、调度和文件工具，模型流和测试项目来源使用夹具。检查用户答复之前不会写文件、答复草稿能跨视图保留、交叉提问能关联、修正能落盘、复核能读回、同名成果不会重复列出、讨论不改文件以及刷新后能恢复。

## 对照实验的边界

`group-benchmark.test.ts` 通过真实的 Squad 调度、Pi 循环及本地文件读取工具运行。模型响应由同一个确定性计算函数提供。每次释放一批已并发发出的模型请求，记录批数和请求数。结果校验覆盖各组净额、退款笔数和总净额，文件场景额外检查每个文件恰好读取一次。

批数表示模型请求的依赖深度。不要将它换算为真实延迟或费用。真实服务还受并发限额、缓存、模型输出长度、工具执行时间等因素影响。比较实际模型时，应固定权限、版本、材料与验收标准，同时记录错漏、重复工作、工具记录、用量和耗时。
