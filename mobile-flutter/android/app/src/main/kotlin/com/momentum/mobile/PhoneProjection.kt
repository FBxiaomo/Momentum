package com.momentum.mobile

import org.json.JSONObject

internal typealias Fields = Map<String, Any?>

private fun PcItem.fields(projectId: String? = null): Fields = mapOf(
    "id" to id, "name" to name, "project" to projectId, "running" to running,
    "waiting" to awaitingInput, "time" to updatedAt,
)

internal fun ExecutionSummary.fields(): Fields = mapOf(
    "phase" to phase.label, "active" to phase.active, "count" to count,
    "current" to current?.detail, "failures" to failures, "unknown" to unconfirmed,
    "steps" to steps.takeLast(24).map {
        mapOf("kind" to it.kind.detail, "result" to it.state.label, "ms" to it.durationMs,
            "failed" to (it.state == ExecutionState.Failed))
    },
)

private fun PcLine.fields(): Fields = mapOf(
    "id" to stableKey, "user" to user, "text" to text, "execution" to execution?.fields(),
    "attachments" to attachments.map { it.name },
    "files" to files.map { mapOf("id" to it.id, "name" to it.name) },
)

private fun TaskQuestions.fields(): Fields = mapOf(
    "request" to request, "custom" to custom,
    "questions" to questions.map { q ->
        mapOf("id" to q.id, "title" to q.title, "multiple" to q.multiple, "depends" to q.depends,
            "choices" to q.options.map { mapOf("value" to it.value, "label" to it.label) })
    },
)

internal fun DesktopState.workspaceFields(includeDrafts: Boolean = true): Fields {
    val active = homeSnapshot
    val recent = active?.let { it.waiting + it.running + it.recent }.orEmpty()
    return mapOf(
        "ready" to deviceReady, "paired" to paired, "online" to online, "name" to name,
        "status" to status, "code" to code, "pairing" to pairingInProgress, "connecting" to connecting,
        "retrying" to retrying, "error" to error, "access" to fileAccessGeneration,
        "syncing" to homeSyncing, "partial" to homePartial, "canOpen" to canNavigate,
        "notifications" to notifications.enabled, "notificationState" to notifications.status,
        "projects" to projects.map { p ->
            mapOf("id" to p.id, "name" to p.name, "expanded" to (p.id in expandedProjects),
                "loading" to isFolderLoading(p.id), "failed" to folderFailed(p.id),
                "rows" to if (p.id in expandedProjects) folderItems(p.id)?.map { it.fields(p.id) } else null)
        },
        "recent" to recent.take(60).map { it.session.fields(it.project.id) },
        // 会话打开时首页未挂载，跳过 draftTargets() 读取避免每次按键触发整份首页快照重算。
        "drafts" to if (includeDrafts) draftTargets().take(30).map { it.second.fields(it.first.id) } else emptyList<Fields>(),
        "archives" to mapOf("id" to archives.projectId, "loading" to archives.loading,
            "error" to archives.error, "restoring" to archives.restoring, "items" to archives.titles.map {
                mapOf("id" to it.id, "name" to it.title)
            }),
    )
}

internal fun DesktopState.conversationFields(): Fields? {
    val s = session ?: return null
    val p = project ?: return null
    val current = options
    return mapOf(
        "project" to p.id, "projectName" to p.name, "id" to s.id, "name" to s.name,
        "view" to chatViewGeneration, "access" to fileAccessGeneration,
        "loading" to loadingConversation, "busy" to busy, "running" to s.running,
        "more" to hasEarlierMessages, "earlier" to loadingEarlierMessages, "pageError" to olderPageError,
        "unavailable" to unavailableReason, "unconfirmed" to sendUnconfirmed,
        "progress" to uploadProgress, "saving" to savingSetting,
        "files" to attachments.map { mapOf("id" to it.id, "name" to it.name, "size" to it.size) },
        "question" to question?.fields(), "model" to current.model,
        "modelName" to modelCatalog.label(current), "provider" to (current.providerId ?: modelCatalog.providerId),
        "level" to current.thinkingLevel, "levelName" to current.thinkingLevel?.let(::thinkingLabel),
        "levels" to selectableThinking(thinkingLevels).map { mapOf("id" to it, "name" to thinkingLabel(it)) },
        "permission" to current.permission.wire, "permissionName" to current.permission.label,
        "allowAuto" to modelCatalog.autoReview, "notice" to settingNotice?.text,
        "noticeError" to (settingNotice?.failed == true), "catalogBusy" to catalogLoading, "catalogFailed" to catalogFailed,
        "usage" to mapOf("percent" to contextUsage.percent, "tokens" to contextUsage.used,
            "contextWindow" to contextUsage.capacity), "canReadStats" to sessionStatsAvailable,
    )
}

private fun PhoneModelCatalog.fields() = providers.map { provider ->
    mapOf("id" to provider.id,"name" to provider.name,"models" to provider.models.map { model ->
        mapOf("id" to model.id, "name" to model.name)
    })
}

// 平台通道只传已获授权的用户问题和最终回答。Mlin 的授权挑战、凭证和底层事件均留在原生层。
internal fun PhoneAssistant.fields(): Fields = mapOf(
    "granted" to granted, "consent" to deviceConsent, "code" to confirmationCode,
    "working" to working, "notice" to notice, "uncertain" to uncertain,
    "messages" to messages.map { mapOf("user" to it.user, "text" to it.text, "turn" to it.turn) },
)

internal data class PhoneFrame(
    val home: Fields, val conversation: Fields?, val assistant: Fields,
    val catalog: PhoneModelCatalog, val history: List<PcLine>,
) {
    fun conversationChanged(last: PhoneFrame?): Boolean =
        last == null || conversation?.get("view") != last.conversation?.get("view") ||
            home["access"] != last.home["access"] || conversation?.get("id") != last.conversation?.get("id")

    fun mlinScopeChanged(last: PhoneFrame?): Boolean =
        last == null || home["access"] != last.home["access"] ||
            assistant["granted"] != last.assistant["granted"]

    // 历史列表和目录按变化发送；草稿已拆为独立轻量流，按键不会再重造与比对整份快照。
    fun changes(last: PhoneFrame?): Fields = buildMap {
        val changed = conversationChanged(last)
        if (home != last?.home) put("home", home)
        if (last == null || changed || conversation != last.conversation) put("chat", conversation)
        if (last == null || changed || history != last.history) put("history", history.map { it.fields() })
        if (last == null || changed || catalog != last.catalog) put("catalog", catalog.fields())
        if (last == null || changed || assistant != last.assistant) put("assistant", assistant)
    }
}

internal fun DesktopState.replyFields(): Fields = mapOf(
    "view" to chatViewGeneration, "access" to fileAccessGeneration, "project" to project?.id,
    "id" to session?.id, "text" to liveText, "activity" to execution.live?.fields(),
)

// 诊断面板的返回值同样只挑选数值，不允许未经选择的数据进入界面。
internal fun JSONObject.statsFields(): Fields {
    fun numbers(owner: JSONObject?, vararg fields: String) = buildMap<String, Number> {
        for (field in fields) {
            val n = owner?.opt(field) as? Number ?: continue
            if (n.toDouble().isFinite() && n.toDouble() >= 0) put(field,n)
        }
    }
    return numbers(this,"userMessages","assistantMessages","toolCalls","totalMessages","cacheHitRate") + mapOf(
        "tokens" to numbers(optJSONObject("tokens"),"input","output","cacheRead","cacheWrite","total"),
        "usage" to numbers(optJSONObject("contextUsage"),"percent","tokens","contextWindow"),
        "parts" to numbers(optJSONObject("contextComposition"),"rules","conversation","toolResults","memory","summary","images"),
        "last" to numbers(optJSONObject("lastModelRequest"),"firstOutputMs","requestBytes","waitForHeadersMs","httpStatus"),
    )
}
