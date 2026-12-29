# Momentum 移动端首期

## 界面基线

Android 原生界面以 [Momentum Android Design System](./design-system.md) 为设计基线；原有 [交互原型](./home.html) 仅作早期参考。保留 Momentum 品牌红紫、桌面同源图标、首页问候、项目内联会话列表及清晰的三级主导航。组件统一使用原生 Compose 设计原语、连续圆角、克制的磨砂材质、跟手反馈与可中断的弹簧动画，并遵循系统的减少动画设置；不为视觉效果提升 Android 最低支持版本。优先使用兼容的 Miuix 公开设计与动效理念，保留来源说明，不移植竞品专有资源。

安卓端与移动 Web 是不同的界面实现，共享远程协议而非渲染层。Android 源码位于 `android/app/src/main/java/com/momentum/mobile`。视觉升级不能改变配对信任、项目授权、发送语义、草稿保留或手机与桌面窗口独立的规则。新增或调整动效应采用统一 Kotlin token，并同时通过交互、帧耗时与录像验收；模拟器性能只能用于相对回归，真机手感仍需实际设备确认。

## 现有能力与首批接入

| 范围 | 当前接入 | 待验证或后续接入 |
| --- | --- | --- |
| 项目 | 复用项目列表与旧桌面版本回退。选择项目可浏览真实会话和历史。首页输入内容后选择目标项目，草稿进入对应会话，用户可查看项目并发送 | 真机验收打开未运行的项目、历史会话和键盘布局 |
| Mlin | 独立入口复用桌面端授权文档接口，沿用授予时限和切到后台时清除正文的行为 | Mlin 对话、跨项目状态查询和任务调度需要独立的桌面能力和授权边界 |
| 我的 | 复用外观、设备管理、连接检测和版本信息 | 真机检查多设备切换和撤销配对 |
| 配对 | 沿用已有局域网扫码、桌面确认和重连路径 | 用 Android 和 iOS 分别验证扫码及添加到主屏后的配对 |

移动 Web 源码位于 `resources/em-mobile-web`。桌面端负责项目与会话，移动端通过现有协议读取数据和提交操作。正式构建使用现有移动 Web 构建任务。

## 手机和电脑独立浏览

Android 和移动 Web 通过项目 ID 和会话 ID 读取历史。桌面端依据已配对设备的通道权限、项目列表可见性、目录可用性和会话归属校验访问。项目窗口是否打开仅供显示。旧客户端发来的 `project.open` 只校验项目，配对权限不变。新版手机遇到旧电脑端要求打开窗口时提示更新，不自动开窗。

新会话在首次发送时创建。手机发送的会话标识事件不会占用桌面空白标签。手机离开聊天时可以显式解除订阅，断线后恢复当前会话快照，不重发写操作。电脑端应用仍需保持运行。

回归时使用统一版 Momentum。电脑在 A 留一条未发草稿，B 没有窗口。在手机进入 B、切换历史、新建并发送，随后在 A 新建并发送。检查电脑窗口数量、前台项目、标签、输入焦点和草稿都保持不变。再检查快速切换、电脑关闭项目标签、手机重连和撤销配对。

## 公网阶段

Momentum 通过独立的 `momentum-relay.service` 使用 TCP 443 的 WSS 中继，Airhand 使用 UDP 4433。中继源码及 systemd 安装脚本位于 `mobile-relay/`。本机桌面端从 Momentum 数据目录的 `mobile-relay.json` 读取连接参数和专属 TLS 证书。服务在电脑端 App 通道开启时与桌面建立出站连接，手机扫码后经过同一中继完成配对，沿用桌面确认和原有端到端加密协议。

真机验收时，更新电脑端和手机 App，在电脑的「工具箱 → 连接手机」显示 App 二维码，手机关闭 Wi-Fi 后扫码，核对两端的一次性验证码并确认。二维码内含中继访问授权，需要通过可信渠道展示。中继地址和证书发生变更时，需要同步更新电脑端配置并重新配对。当前使用固定 IP 证书，由部署脚本生成，证书续期由维护者主动执行。配对文件及中继令牌需安全备份，禁止进入代码仓库。

服务器自启动及公网联调可分别用 `systemctl status momentum-relay` 和 `node mobile-relay/smoke.cjs <本机中继配置路径>` 检查；后者使用独立临时设备与项目验证加密往返、重连和撤销。3 Mbps 为两套服务共享的带宽，首轮公网验收以文本、列表和任务状态为主。

## 验收顺序

1. 本地完成类型检查、网页构建和移动 Web 测试。
2. 局域网真机完成扫码配对。打开项目、进入历史会话、提交一条新消息，并验证另一台已配对设备的切换。
3. 检查三栏切换、品牌色、减少动画、软键盘、暗色模式、Mlin 文档授权到期和设备撤销。
4. 公网服务可用后，关闭手机 Wi-Fi，使用移动网络重复配对后的查看和发送流程，并测试电脑离线提示及重连。

## Android 系统任务动态

从「我的 → 演示任务动态」启动 25 秒的离线示例。百分比来自演示计时，每 2.5 秒更新同一条通知。点击通知回到 Momentum 示例会话，点击「关闭演示」停止更新。完成后同一条通知改为可清除的普通提示。演示依赖应用进程存活，尚未接入桌面任务事件。

「我的」页显示本次通知的状态。Android 16 及以上只有在系统返回 `FLAG_PROMOTED_ONGOING` 后才显示「实时通知」。厂商请求只标记为「已请求」，设备最终呈现的位置和形态需要真机确认。未获提升时保留普通进度通知。系统或通知渠道被禁用时提示用户打开设置。

正式版在用户主动跟踪有时效的后台任务时，随真实任务事件更新动态。任务需要确认、成功或失败时退出持续状态，按需留下可点按的通知。系统通知只显示简短状态，项目名、消息和任务正文在应用内查看。

| 平台 | 接入和验证 |
| --- | --- |
| 系统支持 Live Updates 的 Android 16+ | 先验证标准系统能力，再用 Pixel、三星等真机确认状态栏、锁屏和通知栏的表现。[Android 开发者文档](https://developer.android.com/develop/ui/views/notifications/live-update) |
| 小米、Redmi、POCO | 已实现本地通知扩展。授权后按协议 2 使用焦点通知，协议 3 及以上附加超级岛大小岛数据。未配置业务、权限关闭或查询异常时走系统通道。[焦点通知开发指南](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2131) |
| OPPO、一加 | 按 ColorOS 机型和版本验证流体云，确认服务及模板接入。[OPPO 开放平台](https://open.oppomobile.com/documentation/page/info?id=12965) |
| vivo、iQOO | 验证 OriginOS 原子岛对标准实时通知的支持，确认厂商开放能力后再增加专用适配。 |
| 荣耀 | 确认 Magic Live 的接入资格，验证灵动胶囊与通知回跳。[荣耀开发者服务平台](https://developer.honor.com/cn/docs/white_paper/guides/introduction) |
| 华为 | 确认目标系统与实况窗接入资格，再验证对应机型。[华为实况窗文档](https://developer.huawei.com/consumer/cn/doc/HMSCore-Guides/android-live-intro-0000001563098012) |
| iOS 后续 | 通过 ActivityKit 验证锁屏实况活动和支持机型的灵动岛。[Apple 开发者文档](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) |

GitHub Android QA 覆盖 API 35 和 36，检查进行中、通知回跳和完成状态，并保留模拟器截图。厂商验收记录机型、系统版本和通知设置，检查实际状态栏展示、锁屏展示、关闭跟踪、完成退出以及禁用实时通知后的普通通知回退。

### 厂商联调

小米默认不发送厂商扩展。按[官方申请说明](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2146)确认业务和包名，获批后在对应构建环境用 Gradle 属性 `momentum.xiaomiTaskBusiness` 填入核定场景。调试包为 `com.momentum.mobile.debug`，正式包为 `com.momentum.mobile`，分别确认权限。客户端还会查询系统的 `notification_focus_protocol` 和 `canShowFocus`。不填其他行业的示例场景。

其余 Android 厂商目前使用 [Android 实时通知](https://developer.android.com/develop/ui/views/notifications/live-update)和普通通知。在每台真机分别记录系统是否提升通知和厂商是否展示胶囊。OPPO、一加的流体云，vivo、iQOO 的原子岛，荣耀 Magic Live 和华为实况窗尚未验证专用通道。华为需确认 AppGallery Connect 实况窗权限与场景。iOS 需独立的原生 App 与 Widget Extension，当前 Android 工程不包含该目标。
