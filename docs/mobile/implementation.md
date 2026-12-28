# Momentum 移动端首期

## 界面基线

以 [交互原型](./home.html) 为设计参考。默认进入「项目」。底部采用白色悬浮胶囊，项目、小迈和个人图标各占三分之一，保留辅助功能标签。选中图标使用品牌紫，浅灰滑块使用项目已有的 Material 3 动效参数，并遵循系统的减少动画设置。首页问候和输入提示使用 Momentum 自有文案。

## 现有能力与首批接入

| 范围 | 当前接入 | 待验证或后续接入 |
| --- | --- | --- |
| 项目 | 复用项目列表与旧桌面版本回退。选择项目可浏览真实会话和历史。首页输入内容后选择目标项目，草稿进入对应会话，用户可查看项目并发送 | 真机验收打开未运行的项目、历史会话和键盘布局 |
| Mlin | 独立入口复用桌面端授权文档接口，沿用授予时限和切到后台时清除正文的行为 | Mlin 对话、跨项目状态查询和任务调度需要独立的桌面能力和授权边界 |
| 我的 | 复用外观、设备管理、连接检测和版本信息 | 真机检查多设备切换和撤销配对 |
| 配对 | 沿用已有局域网扫码、桌面确认和重连路径 | 用 Android 和 iOS 分别验证扫码及添加到主屏后的配对 |

移动 Web 源码位于 `resources/em-mobile-web`。桌面端负责项目与会话，移动端通过现有协议读取数据和提交操作。正式构建使用现有移动 Web 构建任务。

## 公网阶段

Momentum 与 Motide 共用 Ubuntu 服务器，各自使用独立源码与服务。现有 `airhand.service` 使用 UDP 4433。公网版先验证独立中继的配对、桌面端授权、断线恢复和设备撤销，再安排部署。服务器入口暂定为公网 IP 上的 HTTPS/WSS，部署前验证固定公网 IP、TCP 80/443 可达和 IP 证书自动续签。3 Mbps 是两套服务共享的带宽，首轮公网验收以文本对话、列表和任务状态为主。

## 验收顺序

1. 本地完成类型检查、网页构建和移动 Web 测试。
2. 局域网真机完成扫码配对。打开项目、进入历史会话、提交一条新消息，并验证另一台已配对设备的切换。
3. 检查三栏切换、品牌色、减少动画、软键盘、暗色模式、Mlin 文档授权到期和设备撤销。
4. 公网服务可用后，关闭手机 Wi-Fi，使用移动网络重复配对后的查看和发送流程，并测试电脑离线提示及重连。

## Android 系统任务动态

原生原型可以从「我的 → 演示任务动态」启动一条离线示例。Android 16 及以上在系统允许时请求 Live Updates，由系统决定是否显示在状态栏和锁屏。其他情况使用系统通知。点按通知回到 Momentum 示例会话，也可直接关闭演示。完成后同一条通知更新为可清除的完成提示。

正式版在用户主动跟踪有时效的后台任务时，随真实任务事件更新动态。任务需要确认、成功或失败时退出持续状态，按需留下可点按的通知。系统通知只显示简短状态，项目名、消息和任务正文在应用内查看。

| 平台 | 接入和验证 |
| --- | --- |
| 系统支持 Live Updates 的 Android 16+ | 先验证标准系统能力，再用 Pixel、三星等真机确认状态栏、锁屏和通知栏的表现。[Android 开发者文档](https://developer.android.com/develop/ui/views/notifications/live-update) |
| 小米、Redmi | 验证澎湃 OS 焦点通知的业务场景和接入资格，通过后接入厂商接口。[焦点通知开发指南](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2131) |
| OPPO、一加 | 按 ColorOS 机型和版本验证流体云，确认服务及模板接入。[OPPO 开放平台](https://open.oppomobile.com/documentation/page/info?id=12965) |
| vivo、iQOO | 验证 OriginOS 原子岛对标准实时通知的支持，确认厂商开放能力后再增加专用适配。 |
| 荣耀 | 确认 Magic Live 的接入资格，验证灵动胶囊与通知回跳。[荣耀开发者服务平台](https://developer.honor.com/cn/docs/white_paper/guides/introduction) |
| 华为 | 确认目标系统与实况窗接入资格，再验证对应机型。[华为实况窗文档](https://developer.huawei.com/consumer/cn/doc/HMSCore-Guides/android-live-intro-0000001563098012) |
| iOS 后续 | 通过 ActivityKit 验证锁屏实况活动和支持机型的灵动岛。[Apple 开发者文档](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) |

GitHub Android QA 覆盖 API 35 和 36，检查进行中、通知回跳和完成状态，并保留模拟器截图。厂商验收记录机型、系统版本和通知设置，检查实际状态栏展示、锁屏展示、关闭跟踪、完成退出以及禁用实时通知后的普通通知回退。
