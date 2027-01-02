# Momentum Android 发布签名（所有 Agent 必读）

本页是签名的唯一仓库内入口；从任何工作树、Agent 或 CI 开始安卓发布时，先读本页。

## 固定签名身份

- 安装包名：`com.momentum.mobile`（Debug 包名不同）。
- 证书 SHA-256：`AC62ACF8B28FA9E9A4BB0A0D62E87D49889B0FCEFC57BE08AC1BB3FC1A608B56`。
- 证书有效期至 2126-12-29。后续测试包、RC、正式包以及未来 Flutter 替代版必须复用该身份；不能重新生成签名、用 Debug 密钥替代或绕过升级校验。
- GitHub Actions 可构建未签名 APK，但不能因此认为 APK 已签名或可发布；桌面安装包校验与 Android 安装签名是不同概念。

## 原始签名环境（项目外，Windows）

在原开发电脑使用原 Windows 用户，进入 `%USERPROFILE%\.momentum-android-signing\`。目录内有 `momentum.p12`（私钥容器）、`momentum.cer`（公开证书）、`fingerprint.txt`、`password.dpapi`（Windows 用户绑定的加密密码）、`last-version-code.txt`、`SIGNING.md` 和历史签名脚本。目录可能隐藏；工作树不会复制它。不要将私钥、DPAPI 文件、密码或其编码写进 Git、聊天、日志、构建产物或上传到云端。

在 Windows 上执行仓库内只读检查：
```powershell
pwsh -NoProfile -File scripts/check-android-signing.ps1
```
该脚本只输出证书指纹、密钥是否可用、上次版本码和工具存在状态，不打印密码或密钥。远端或其他 Windows 用户无法解密时，交给原开发电脑的授权发布者，不要重新生成密钥。

## 发布与验收

1. 使用明确来源的 GitHub Actions 构建未签名 APK；核对候选 commit/tag、产物 SHA-256、包名与 versionName。versionCode 必须大于旧版和签名目录记录。
2. 使用原 Windows 用户及官方 Android Build Tools 36.0.0（`aapt`、`apksigner`、`zipalign`）与 Java 17 完成签名。历史工具目录 `%LOCALAPPDATA%\Momentum\AndroidTools` 可能被清理；缺失时仅准备必要的便携式工具，优先 D 盘，勿重装整个 SDK。历史脚本在签名目录内，其 `$PSScriptRoot/../package.json` 假定脚本位于项目 android/ 下，不能直接从签名目录调用；使用当前发布候选的签名工具并显式核对版本，禁止修改私钥或生成新证书。
3. 使用 apksigner 验证签名及固定 SHA-256、zipalign 验证 16 KB 对齐、核对安装包及旧正式 APK 的同一签名身份，确认版本与实际候选一致，再交付或上传 Release。
4. 联合桌面/Android 发布须在同一版本签名 APK 和桌面附件均齐全、验证通过后才公开。若缺少签名、版本码倒退、证书不符、来源不明或无法验证，停止 Android 发布；不要发送 unsigned/pending 文件。
5. 提交此说明及固定指纹即可，绝不提交私钥、密码或备份。不同工作树同步文档而非复制密钥；负责人须在交接记录中注明该入口。

本页不授权任何签名、推送或发版动作；须遵守本轮发布范围及用户授权。
