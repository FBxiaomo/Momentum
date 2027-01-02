# Momentum 发版

“发布内测”“再发一个内测”按下述 SOP 发布 vX.Y.Z-rc.N，GitHub 标记 Pre-release，绝不设为 Latest。“发版”“发布正式版”发布 vX.Y.Z，当前 RC 周期优先转正。“准备下个开发版本”只在本地准备 RC，不提交、不推送。日常开发默认采用未发布的 RC 编号。

执行 `CLAUDE.md` 的「release 发版 SOP」。正式版本通过版本标签触发 `.github/workflows/release.yml`，由 GitHub Actions 构建三平台产物、校验上传附件并公开 Release。应用内自动下载是发版验收项。

自动下载使用 GitHub Release 附件的 SHA-256 和文件大小校验。桌面附件下载校验与 Android 安装签名是不同概念。Android 测试包、RC、正式包均必须沿用固定签名；任何 Agent 或工作树发版前先读 `docs/mobile/android-signing.md`，运行只读预检 `pwsh -NoProfile -File scripts/check-android-signing.ps1`。原签名保存在原 Windows 用户的 `%USERPROFILE%/.momentum-android-signing`，不能因找不到而重新生成密钥；不传播私钥或密码。签名或产物校验失败须暂停发布并修复。
