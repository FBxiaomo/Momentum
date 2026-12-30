# Momentum 手机端

Android 使用原生 Kotlin 和 Jetpack Compose 界面，应用源码位于 `android/app/src/main/java/com/momentum/mobile`。手机浏览器使用 `resources/em-mobile-web`。两者共享电脑端的配对和会话协议。设计与验证见[界面规范](./design-system.md)、[原生体验记录](./android-experience-v2.md)及[模拟器验收](../../android/qa/EXPERIENCE.md)。

## Android 使用路径

- **项目**　点按或上推工作卡片，查看待确认、运行中、最近活动和新任务。卡片可打开相应会话，同时有多项工作时也可进入全部任务。右滑打开侧栏，搜索项目名和已授权的会话标题。侧栏内可展开多个项目。
- **对话**　先显示用户选中的会话，再读取内容。长历史先取最近 48 条可见消息。向上加载时保留当前阅读位置，切换后丢弃迟到的响应。断线不自动重放发送、回答或停止操作。
- **Mlin**　手机发起请求，电脑确认后才能使用主会话。授权仅绑定当前 App 连接，最长 15 分钟。消息按主会话队列执行，回复可能引用此前的上下文，但手机不读取主会话历史。文档授权独立生效，离开应用后清除已显示的文档。
- **我的**　扫码连接电脑、管理配对、设置任务动态、选择更新渠道与下载来源。手机可独立切换正式版或包含候选版的渠道。
- **手机浏览器**　保留网页配对、会话、附件、文档授权和连接检测。此次 Android 的原生菜单、系统通知与更新安装器仅适用于 App。

## Android 更新

默认由用户手动检查，可开启启动检查。启动检查距上次成功检查至少 8 小时。查找已公开且实际带有对应 APK 的 Release，跳过草稿和仅含桌面附件的版本。GitHub 接口不可用时读取本仓库官网生成的公开索引。候选版的数字编号按数值比较，切换渠道不降级。

用户选择的镜像只传输文件。下载器始终使用官方名称、文件大小和 SHA-256，继续核对包名、版本号、递增的 versionCode 和已安装应用的签名身份。校验成功后，可选系统安装器或保存 APK。请求安装权限仅由用户点击「立即安装」触发。缓存文件通过限定路径的 FileProvider 只读交给安装器。调试包拥有独立包名，不能代替正式包验证覆盖安装。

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

打开「我的 → 任务动态」并授予通知权限。有真实工作后，客户端合并电脑端的会话摘要、当前会话快照和任务事件，按项目与会话共同区分任务。待回答的问题优先。没有可靠百分比时只显示实际状态。仅观测到从运行转为空闲时显示「本轮任务已结束」，不把空闲推断成成功。被移除的项目、归档会话或已撤销的配对不会触发完成提示。

开启跟踪后，正在进行的跨设备消息通过现有连接与前台服务保持同步。未观察到活动任务时不启动额外轮询。待答、结束、关闭跟踪或断线时退出持续状态。断线后保留已收到的待答入口，点按可唤醒重连并返回对应会话。系统通知不展示项目名、提问或会话正文。系统强制结束应用后不保证后台送达。

Android 16 及以上只有在系统返回 `FLAG_PROMOTED_ONGOING` 后才显示「实时通知」。厂商请求只标记为「已请求」，最终位置和形态需要真机确认。未获提升时保留普通通知。

| 平台 | 接入和验证 |
| --- | --- |
| 系统支持 Live Updates 的 Android 16+ | 先验证标准系统能力，再用 Pixel、三星等真机确认状态栏、锁屏和通知栏的表现。[Android 开发者文档](https://developer.android.com/develop/ui/views/notifications/live-update) |
| 小米、Redmi、POCO | 已实现本地通知扩展。授权后按协议 2 使用焦点通知，协议 3 及以上附加超级岛大小岛数据。未配置业务、权限关闭或查询异常时走系统通道。[焦点通知开发指南](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2131) |
| OPPO、一加 | 按 ColorOS 机型和版本验证流体云，确认服务及模板接入。[OPPO 开放平台](https://open.oppomobile.com/documentation/page/info?id=12965) |
| vivo、iQOO | 验证 OriginOS 原子岛对标准实时通知的支持，确认厂商开放能力后再增加专用适配。 |
| 荣耀 | 确认 Magic Live 的接入资格，验证灵动胶囊与通知回跳。[荣耀开发者服务平台](https://developer.honor.com/cn/docs/white_paper/guides/introduction) |
| 华为 | 确认目标系统与实况窗接入资格，再验证对应机型。[华为实况窗文档](https://developer.huawei.com/consumer/cn/doc/HMSCore-Guides/android-live-intro-0000001563098012) |
| iOS 后续 | 通过 ActivityKit 验证锁屏实况活动和支持机型的灵动岛。[Apple 开发者文档](https://developer.apple.com/documentation/activitykit/displaying-live-data-with-live-activities) |

GitHub Android QA 的 tasks 场景在 API 36 验证运行中、待答、通知回跳、提交回答和结束状态。厂商验收记录机型、系统版本和通知设置，检查实际状态栏展示、锁屏展示、关闭跟踪、完成退出以及禁用实时通知后的普通通知回退。

### 厂商联调

小米默认不发送厂商扩展。按[官方申请说明](https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2146)确认业务和包名，获批后在对应构建环境用 Gradle 属性 `momentum.xiaomiTaskBusiness` 填入核定场景。调试包为 `com.momentum.mobile.debug`，正式包为 `com.momentum.mobile`，分别确认权限。客户端还会查询系统的 `notification_focus_protocol` 和 `canShowFocus`。不填其他行业的示例场景。

其余 Android 厂商目前使用 [Android 实时通知](https://developer.android.com/develop/ui/views/notifications/live-update)和普通通知。在每台真机分别记录系统是否提升通知和厂商是否展示胶囊。OPPO、一加的流体云，vivo、iQOO 的原子岛，荣耀 Magic Live 和华为实况窗尚未验证专用通道。华为需确认 AppGallery Connect 实况窗权限与场景。iOS 需独立的原生 App 与 Widget Extension，当前 Android 工程不包含该目标。
