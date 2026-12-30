package com.momentum.mobile

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import org.json.JSONObject

// 与普通会话缓存分离。归档列表没有正文、缩略图、消息预览或活动时间。
internal data class ArchivedTitle(val id: String, val title: String)

internal class ProjectArchives(
    private val scope: CoroutineScope,
    private val activeLink: () -> DesktopLink?
) {
    var projectId by mutableStateOf<String?>(null)
        private set
    var titles by mutableStateOf<List<ArchivedTitle>>(emptyList())
        private set
    var loading by mutableStateOf(false)
        private set
    var restoring by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private var request: Job? = null

    fun close() {
        request?.cancel()
        request = null
        projectId = null
        loading = false
        restoring = null
        titles = emptyList()
        error = null
    }

    fun show(project: String) {
        close()
        projectId = project
        val link = activeLink()
        if (link == null) {
            error = "重新连接后可查看已归档会话"
            return
        }
        loading = true
        request = scope.launch {
            try {
                val result = link.command("session.list", project,
                    data = obj("summaryOnly" to true, "archivedTitles" to true)) as? JSONObject
                ensureActive()
                if (activeLink() !== link || projectId != project) return@launch
                // 旧电脑会返回普通列表，绝不将其中的会话误认为已归档。
                val rows = result?.optJSONArray("archivedTitles")
                if (rows == null) {
                    error = "请更新电脑端后查看已归档会话"
                    return@launch
                }
                titles = withContext(Dispatchers.Default) {
                    (0 until rows.length()).mapNotNull { index ->
                        val row = rows.optJSONObject(index) ?: return@mapNotNull null
                        val id = (row.opt("sessionId") as? String)?.takeIf(String::isNotBlank) ?: return@mapNotNull null
                        ArchivedTitle(id, (row.opt("title") as? String)?.takeIf(String::isNotBlank) ?: "未命名会话")
                    }.distinctBy { it.id }
                }
            } catch (e: Exception) {
                ensureActive()
                error = (e as? LinkError)?.detail ?: "暂时无法读取归档标题"
            } finally { if (isActive) loading = false }
        }
    }

    fun restore(project: String, title: ArchivedTitle, open: () -> Unit) {
        if (project != projectId || loading || restoring != null || title !in titles) return
        val link = activeLink() ?: return
        restoring = title.id
        error = null
        request = scope.launch {
            try {
                val result = link.command("session.archive", project, title.id, obj("archived" to false)) as? JSONObject
                ensureActive()
                if (activeLink() !== link || projectId != project) return@launch
                if (result?.optBoolean("ok") != true) {
                    error = "电脑未确认恢复，请刷新归档列表"
                    return@launch
                }
                titles = titles.filterNot { it.id == title.id }
                restoring = null
                // 只有这一处在收到同一连接上的成功回执后，才允许导航和首次快照请求。
                open()
            } catch (e: Exception) {
                ensureActive()
                error = (e as? LinkError)?.detail ?: "恢复未确认，请刷新列表后检查"
            } finally { if (isActive) restoring = null }
        }
    }
}
