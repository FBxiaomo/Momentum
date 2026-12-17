---
description: 审查并发布 Momentum，可指定正式版本号
---

执行根目录 `CLAUDE.md` 的「release 发版 SOP」。依次完成隐私审查、质量门禁、版本与公开更新日志、提交打标及推送，并核实 GitHub Actions 状态。

版本参数为 `${ARGUMENTS:-自动判断 SemVer}`。沿用用户本轮对分支、发布范围和预演的明确限制。
