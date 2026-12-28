package com.momentum.mobile

import android.app.Application
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import org.json.JSONArray
import org.json.JSONObject

data class PcItem(val id: String, val name: String, val open: Boolean = true, val running: Boolean = false,
    val updatedAt: Long = 0L, val awaitingInput: Boolean = false)
data class PcLine(val user: Boolean, val text: String)
private fun JSONArray.rows() = (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONArray.strings() = (0 until length()).mapNotNull { opt(it) as? String }
private fun JSONObject.textOrNull(key: String) = (opt(key) as? String)?.takeIf { it.isNotBlank() }
private fun JSONObject.catalog(): PhoneModelCatalog {
    val current = textOrNull("currentProvider")
    val directory = optJSONArray("providers")?.rows().orEmpty()
    val provider = (if (current != null) directory.find { it.optString("id") == current } else directory.firstOrNull())
        ?: return PhoneModelCatalog()
    return PhoneModelCatalog(provider.textOrNull("id"), provider.textOrNull("name"), provider.textOrNull("currentModel"), provider.optJSONArray("models")?.rows().orEmpty().mapNotNull { row ->
            val id = row.optString("id").takeIf { it.isNotBlank() } ?: return@mapNotNull null
            PhoneModel(id, row.optString("name").ifBlank { id }, row.optJSONArray("thinkingLevels")?.strings())
        })
}
private fun Permission.wire() = when (this) {
    Permission.ReadOnly -> "readonly"
    Permission.Full -> "full"
    Permission.Standard -> "standard"
}
// Older desktop versions omit status; archivedAt is already present in protocol v1.
private fun JSONArray.activeSessions() = rows().filter { it.optLong("archivedAt", 0L) == 0L }.map {
    PcItem(it.getString("sessionId"), it.optString("title").ifBlank { "未命名会话" },
        running = it.optString("status") == "running", updatedAt = it.optLong("updatedAt"),
        awaitingInput = it.optBoolean("awaitingInput"))
}

internal fun toggleExpandedProject(ids: Set<String>, projectId: String): Set<String> =
    if (projectId in ids) ids - projectId else ids + projectId

internal fun reconnectDelayMillis(failures: Int): Long =
    (1_000L shl failures.coerceIn(0, 5)).coerceAtMost(30_000L)

class DesktopState(app: Application) : AndroidViewModel(app) {
    private val vault = DesktopVault(app)
    private var connection: Job? = null
    private var client: DesktopLink? = null
    private var operation: Job? = null
    private var updates: Job? = null
    private var modelRefresh: Job? = null
    private var listPoll: Job? = null
    private var homePoll: Job? = null
    private var homeVisible = false
    private val homeSynced = mutableStateMapOf<String, Long>()
    var homeProjectListReady by mutableStateOf(false)
        private set
    var homeSyncing by mutableStateOf(false)
        private set
    val homeSyncedCount get() = projects.count { homeSynced.containsKey(it.id) }
    internal fun homeSessions(): List<HomeSession> = projects.flatMap { project ->
        if (!homeSynced.containsKey(project.id)) emptyList()
        else folderSessions[project.id].orEmpty().map { HomeSession(project, it) }
    }
    private var device: JSONObject? = runCatching { vault.load() }.getOrNull()
    private var foreground = false
    private var drawerVisible = false
    private var visibleFolders = emptySet<String>()
    private val pendingFolders = linkedSetOf<String>()
    private val folderWake = Channel<Unit>(Channel.CONFLATED)
    private val folderSessions = mutableStateMapOf<String, List<PcItem>>()
    private val folderLoading = mutableStateMapOf<String, Boolean>()
    private val folderErrors = mutableStateMapOf<String, Boolean>()
    var expandedProjects by mutableStateOf(emptySet<String>())
        private set
    private var dirty = false
    private var sendingKey: Pair<String?, String?>? = null
    private val uncertain = mutableStateMapOf<Pair<String?, String?>, Boolean>()
    var paired by mutableStateOf(device != null)
    var online by mutableStateOf(false)
    var status by mutableStateOf("连接电脑")
    var name by mutableStateOf(device?.optString("pcName") ?: "")
    var error by mutableStateOf<String?>(null)
    var code by mutableStateOf("")
    var connecting by mutableStateOf(false)
    var pairingInProgress by mutableStateOf(false)
        private set
    var retrying by mutableStateOf(false)
        private set
    var projects by mutableStateOf(emptyList<PcItem>())
    var project by mutableStateOf<PcItem?>(null)
    var session by mutableStateOf<PcItem?>(null)
    var chatViewGeneration by mutableIntStateOf(0)
        private set
    var lines by mutableStateOf(emptyList<PcLine>())
    var options by mutableStateOf(ChatOptions())
    var modelCatalog by mutableStateOf(PhoneModelCatalog())
        private set
    private var sessionThinking by mutableStateOf<List<String>?>(null)
    val thinkingLevels: List<String>?
        get() = sessionThinking ?: if (options.providerId == null || options.providerId == modelCatalog.providerId)
            modelCatalog.supported(options.model) else null
    var busy by mutableStateOf(false)
    var projectClosed by mutableStateOf(false)
        private set
    private val drafts = mutableStateMapOf<Pair<String?,String?>,String>()
    private val key get() = project?.id to session?.id
    val sendUnconfirmed get() = uncertain[key] == true
    var draft: String
        get() = drafts[key].orEmpty()
        set(text) { drafts[key] = text }
    init { if (paired) connect() }

    fun setForeground(value: Boolean) {
        foreground = value
        if (value && online) {
            scheduleRefresh()
            if (drawerVisible) queueFolders(visibleFolders)
        }
        syncHome()
    }

    fun folderItems(id: String): List<PcItem>? = folderSessions[id]
    fun isFolderLoading(id: String): Boolean = folderLoading[id] == true
    fun folderFailed(id: String): Boolean = folderErrors[id] == true

    private fun queueFolders(ids: Set<String>) {
        pendingFolders.addAll(ids.intersect(expandedProjects))
        folderWake.trySend(Unit)
    }

    fun setHomeVisible(value: Boolean) {
        homeVisible = value
        syncHome()
    }

    // Home reads one authorized project summary at a time, only in the foreground.
    // Do not enumerate snapshots or open windows; the drawer shares the same cache.
    private fun syncHome() {
        val link = client
        if (!homeVisible || !foreground || drawerVisible || !online || link == null) {
            homePoll?.cancel(); homePoll = null; homeSyncing = false
            return
        }
        if (homePoll?.isActive == true) return
        homePoll = viewModelScope.launch {
            try {
                while (isActive && client === link && homeVisible && foreground && !drawerVisible) {
                    operation?.join()
                    homeSyncing = true
                    try {
                        refreshProjects(link)
                        homeProjectListReady = true
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) {
                        homeProjectListReady = false
                        homeSynced.clear()
                        homeSyncing = false
                        delay(15_000)
                        continue
                    }
                    val visible = projects.map { it.id }
                    for (id in visible) {
                        ensureActive()
                        if (client !== link || !homeVisible || drawerVisible || !foreground) break
                        if (projects.none { it.id == id }) continue
                        operation?.join()
                        try {
                            val rows = readSessions(link, id)
                            if (client === link && online && projects.any { it.id == id }) {
                                updateFolder(id, rows)
                                homeSynced[id] = System.currentTimeMillis()
                            }
                        } catch (e: CancellationException) { throw e }
                        catch (_: Exception) { homeSynced.remove(id) }
                        delay(100)
                    }
                    homeSyncing = false
                    delay(15_000)
                }
            } finally { homeSyncing = false }
        }
    }

    fun setDrawerVisible(value: Boolean) {
        drawerVisible = value
        if (value) queueFolders(visibleFolders)
        else {
            visibleFolders = emptySet()
            pendingFolders.clear()
        }
        syncHome()
    }

    fun setVisibleFolders(ids: Set<String>) {
        val incoming = ids - visibleFolders
        visibleFolders = ids
        if (drawerVisible && incoming.isNotEmpty()) queueFolders(incoming)
    }

    fun toggleFolder(target: PcItem) {
        expandedProjects = toggleExpandedProject(expandedProjects, target.id)
        if (target.id in expandedProjects) queueFolders(setOf(target.id))
        else pendingFolders.remove(target.id)
    }

    fun retryFolder(target: PcItem) {
        if (!online || target.id !in expandedProjects) return
        folderErrors.remove(target.id)
        queueFolders(setOf(target.id))
    }

    private fun cancelOperations() {
        updates?.cancel()
        updates = null
        listPoll?.cancel()
        listPoll = null
        homePoll?.cancel(); homePoll = null
        homeSynced.clear(); homeSyncing = false; homeProjectListReady = false
        folderLoading.clear()
        sendingKey?.let { uncertain[it] = true }
        sendingKey = null
        operation?.cancel()
        operation = null
        dirty = false
        busy = false
    }

    fun stop(forget: Boolean = false) {
        connection?.cancel()
        connection = null
        online = false
        cancelOperations()
        client?.close()
        client = null
        connecting = false
        pairingInProgress = false
        retrying = false
        code = ""
        if (forget) {
            leave()
            vault.clear()
            device = null
            projects = emptyList()
            expandedProjects = emptySet()
            pendingFolders.clear()
            folderSessions.clear()
            folderLoading.clear()
            folderErrors.clear()
            drafts.clear()
            uncertain.clear()
            paired = false
            name = ""
        }
        status = if (paired) "已断开 · $name" else "连接电脑"
    }

    fun connect(uri: String? = null) {
        stop()
        error = null
        connecting = true
        pairingInProgress = uri != null
        status = "正在连接电脑…"
        connection = viewModelScope.launch {
            if (uri != null) {
                val pairing = DesktopLink()
                try {
                    val saved = pairing.pair(uri) { code = it; status = "等待电脑确认" }
                    vault.save(saved)
                    device = saved
                    paired = true
                    name = saved.getString("pcName")
                    code = ""
                    pairingInProgress = false
                } catch (e: Exception) {
                    if (!isActive) return@launch
                    stop()
                    error = (e as? LinkError)?.detail ?: "连接失败，请检查网络、电脑端 App 通道和配对二维码"
                    return@launch
                } finally { pairing.close() }
            }
            val credential = device ?: run { stop(); return@launch }
            var failures = 0
            while (isActive) {
                val link = DesktopLink()
                client = link
                try {
                    link.listen(credential, {
                        failures = 0
                        connecting = false
                        retrying = false
                        online = true
                        status = "已连接 · $name"
                        // The new authenticated link must restore subscriptions and snapshots,
                        // not just the project picker. Never replay a mutation such as session.send.
                        load { restore(it) }
                        pollVisibleFolders(link)
                        syncHome()
                    }, { scheduleRefresh() })
                } catch (e: Exception) {
                    if (!isActive) return@launch
                    if (e is Revoked) {
                        stop(true)
                        error = "配对已失效，请重新扫码"
                        return@launch
                    }
                } finally {
                    if (client === link) {
                        online = false
                        cancelOperations()
                        client = null
                    }
                    link.close()
                }
                if (!isActive) break
                // Each attempt has a new socket, nonce, sequence and authenticated hello.
                connecting = true
                retrying = true
                status = "连接中断，正在自动重连…"
                delay(reconnectDelayMillis(failures))
                failures = (failures + 1).coerceAtMost(5)
            }
        }
    }

    private suspend fun readSessions(link: DesktopLink, p: String): List<PcItem> =
        (link.command("session.list", p, data = obj("summaryOnly" to true)) as JSONArray).activeSessions()

    private suspend fun refreshProjects(link: DesktopLink) {
        val latest = (link.command("project.list") as JSONArray).rows().map {
            PcItem(it.getString("id"), it.getString("name"), it.optBoolean("open", true))
        }
        currentCoroutineContext().ensureActive()
        if (client !== link || !online) return
        projects = latest
        val visibleIds = projects.mapTo(mutableSetOf()) { it.id }
        expandedProjects = expandedProjects.intersect(visibleIds)
        folderSessions.keys.filterNot { it in visibleIds }.forEach { folderSessions.remove(it) }
        folderErrors.keys.filterNot { it in visibleIds }.forEach { folderErrors.remove(it) }
        homeSynced.keys.filterNot { it in visibleIds }.forEach { homeSynced.remove(it) }
        pendingFolders.retainAll(visibleIds)
        if (drawerVisible) queueFolders(visibleFolders)
    }

    private suspend fun restore(link: DesktopLink) {
        refreshProjects(link)
        val p = project?.id ?: return
        val sid = session?.id
        val current = projects.find { it.id == p }
        // A desktop user may have explicitly closed a window while offline; preserve the page,
        // but require a deliberate tap before opening a desktop window again.
        projectClosed = current?.open != true
        if (projectClosed) return
        if (project?.id != p) return
        project = current
        modelCatalog = (link.command("capability.models") as JSONObject).catalog()
        if (!sid.isNullOrBlank() && key == (p to sid)) {
            applySnapshot(link.command("session.snapshot", p, sid) as JSONObject)
        }
    }

    fun reopenProject() {
        val id = project?.id ?: return
        if (!online || busy) return
        load { link ->
            link.command("project.open", id)
            restore(link)
        }
    }

    private fun updateFolder(id: String, rows: List<PcItem>) {
        folderSessions[id] = rows
        if (project?.id == id) {
            rows.find { it.id == session?.id }?.let { session = it }
        }
    }

    private fun updateCurrentRow() {
        val id = project?.id ?: return
        val item = session?.takeIf { it.id.isNotBlank() } ?: return
        val rows = folderSessions[id].orEmpty()
        folderSessions[id] = if (rows.any { it.id == item.id }) {
            rows.map { if (it.id == item.id) item else it }
        } else listOf(item) + rows
    }

    private fun pollVisibleFolders(link: DesktopLink) {
        listPoll?.cancel()
        listPoll = viewModelScope.launch {
            while (isActive && client === link && online) {
                val signaled = withTimeoutOrNull(3_000) { folderWake.receive(); true } ?: false
                if (!foreground || !drawerVisible) continue
                val ids = if (signaled) pendingFolders.toList()
                    else expandedProjects.intersect(visibleFolders).toList()
                pendingFolders.removeAll(ids.toSet())
                // One sequential read worker for the drawer. Only visible expanded folders
                // are periodically refreshed; opening a folder queues its initial load.
                for (id in ids) {
                    if (!isActive || client !== link || !drawerVisible || !foreground) break
                    if (id !in expandedProjects) continue
                    operation?.join()
                    if (!isActive || client !== link || !drawerVisible || id !in expandedProjects) continue
                    if (folderSessions[id] == null) folderLoading[id] = true
                    try {
                        val rows = readSessions(link, id)
                        if (client === link && online && projects.any { it.id == id }) {
                            updateFolder(id, rows)
                            folderErrors.remove(id)
                        }
                    } catch (_: Exception) {
                        if (!isActive) break
                        if (client === link && online) folderErrors[id] = true
                    } finally {
                        if (client === link) folderLoading.remove(id)
                    }
                }
            }
        }
        if (drawerVisible) queueFolders(visibleFolders)
    }

    private fun load(block: suspend (DesktopLink) -> Unit) {
        val link = client
        if (!online || link == null) return
        operation?.cancel()
        operation = viewModelScope.launch {
            busy = true
            try { block(link) }
            catch (e: Exception) {
                // Transport loss is handled once by the connection loop; don't stack modal errors.
                if (isActive && online && e !is LinkInterrupted)
                    error = (e as? LinkError)?.detail ?: "操作未确认，请刷新会话后检查结果"
            } finally { if (isActive) busy = false }
        }
    }
    fun leave() {
        modelRefresh?.cancel()
        modelRefresh = null
        sendingKey?.let { uncertain[it] = true }
        sendingKey = null
        operation?.cancel()
        updates?.cancel()
        updates = null
        dirty = false
        busy = false
        projectClosed = false
        project = null
        session = null
        lines = emptyList()
    }

    // The folder row only changes expansion. A concrete session or the project-local
    // new-session button is the only action that opens a chat/desktop window.
    fun openFromFolder(target: PcItem, item: PcItem, text: String, opened: () -> Unit) {
        if (!online || busy) return
        if (item.id.isNotBlank() && key == (target.id to item.id) && !projectClosed) {
            opened()
            return
        }
        load { link ->
            val latest = projects.find { it.id == target.id } ?: return@load
            if (!latest.open) link.command("project.open", target.id)
            val catalog = (link.command("capability.models") as JSONObject).catalog()
            val data = if (item.id.isEmpty()) link.command("session.create", target.id) as JSONObject
                else link.command("session.snapshot", target.id, item.id) as JSONObject
            val cache = data.optJSONObject("cache") ?: data
            val model = cache.optString("model").ifEmpty { catalog.currentModel.orEmpty() }
            val settings = ChatOptions(model.ifEmpty { "默认模型" },
                Permission.entries.find { it.wire() == cache.optString("permissionMode") } ?: Permission.Standard,
                cache.textOrNull("thinkingLevel"), cache.textOrNull("provider") ?: catalog.providerId)
            currentCoroutineContext().ensureActive()
            // Do not clear the previous conversation or dismiss the drawer before the selected
            // chat is ready; a disconnection during loading preserves the existing selection.
            updates?.cancel()
            updates = null
            dirty = false
            project = latest.copy(open = true)
            projects = projects.map { if (it.id == target.id) it.copy(open = true) else it }
            projectClosed = false
            expandedProjects = expandedProjects + target.id
            modelCatalog = catalog
            sessionThinking = null
            options = settings
            lines = emptyList()
            chatViewGeneration++
            session = item
            applySnapshot(data)
            if (item.id.isEmpty() && text.isNotBlank()) {
                draft = listOf(draft, text).filter { it.isNotBlank() }.joinToString("\n")
            }
            opened()
        }
    }

    private fun applySnapshot(data: JSONObject) {
        val item = session ?: return
        if (data.has("status")) {
            val updated = item.copy(running = data.optString("status") == "running",
                awaitingInput = (data.optJSONArray("pendingAsks")?.length() ?: 0) > 0)
            session = updated
            // An already archived active chat stays readable, but must not reappear in the drawer.
            val id = project?.id
            if (id != null) folderSessions[id]?.let { rows ->
                folderSessions[id] = rows.map { if (it.id == updated.id) updated else it }
            }
        }
        val thinking = data.optJSONObject("thinking")
        sessionThinking = thinking?.optJSONArray("available")?.strings()
        data.optJSONObject("cache")?.let { cache ->
            options = options.copy(model = cache.optString("model").ifBlank { options.model },
                permission = Permission.entries.find { it.wire() == cache.optString("permissionMode") } ?: options.permission,
                providerId = cache.textOrNull("provider") ?: options.providerId,
                thinkingLevel = cache.textOrNull("thinkingLevel") ?: thinking?.textOrNull("level") ?: options.thinkingLevel)
        }
        if (data.optJSONObject("cache") == null) {
            thinking?.textOrNull("level")?.let { options = options.copy(thinkingLevel = it) }
        }
        val entries = data.optJSONArray("messages") ?: return
        lines = entries.rows().mapNotNull { row ->
            val role = row.optString("type")
            if (role != "user" && role != "assistant") return@mapNotNull null
            val body = row.optJSONObject("message")?.opt("content") ?: row.opt("message")
            val text = when (body) {
                is JSONArray -> body.rows().filter { it.optString("type") == "text" }.joinToString("\n") { it.optString("text") }
                is String -> body
                else -> ""
            }
            if (text.isBlank()) null else PcLine(role == "user", text)
        }
    }
    private fun scheduleRefresh() {
        if (session?.id.isNullOrBlank() || !online || projectClosed) return
        dirty = true
        if (updates?.isActive == true) return
        updates = viewModelScope.launch {
            while (dirty) {
                delay(800)
                operation?.join()
                dirty = false
                val p = project?.id ?: return@launch
                val sid = session?.id?.takeIf { it.isNotBlank() } ?: return@launch
                val link = client ?: return@launch
                try {
                    val data = link.command("session.snapshot", p, sid) as JSONObject
                    if (client === link && key == (p to sid)) applySnapshot(data)
                } catch (_: Exception) { /* next event or reconnect will recover the snapshot */ }
            }
        }
    }
    fun send() {
        if (busy || !online || projectClosed || draft.isBlank() || sendUnconfirmed) return
        val text = draft
        val previous = key
        load { link ->
            val p = requireNotNull(project).id
            val sid = session?.id?.takeIf { it.isNotBlank() }
            sendingKey = previous
            try {
                val response = link.command("session.send", p, sid, obj("text" to text,
                    "permissionMode" to options.permission.wire(), "model" to options.model.takeUnless { it == "默认模型" },
                    "thinkingLevel" to options.thinkingLevel,
                    "provider" to options.providerId?.takeIf { sid == null && modelCatalog.models.any { model -> model.id == options.model } })) as JSONObject
                val newId = response.getString("sessionId")
                val extra = draft.takeUnless { it == text }.orEmpty()
                drafts.remove(previous)
                uncertain.remove(previous)
                session = if (sid == null) PcItem(newId, text.take(32), running = true, updatedAt = System.currentTimeMillis())
                    else session?.copy(running = true, updatedAt = System.currentTimeMillis())
                draft = extra
                lines = lines + PcLine(true, text)
                if (sid == null) updateCurrentRow()
                else folderSessions[p]?.let { rows ->
                    folderSessions[p] = rows.map { if (it.id == sid) it.copy(running = true) else it }
                }
                scheduleRefresh()
            } catch (e: Exception) {
                // This may have reached the PC before the acknowledgement was lost.
                // Preserve the draft and require explicit acknowledgement before another send.
                if (paired && e !is LinkError) uncertain[previous] = true
                throw e
            } finally { if (sendingKey == previous) sendingKey = null }
        }
    }
    fun acknowledgeUnconfirmed() { uncertain.remove(key) }
    fun refreshModelCatalog() {
        val link = client ?: return
        val current = key
        if (!online || projectClosed || busy) return
        modelRefresh?.cancel()
        modelRefresh = viewModelScope.launch {
            try {
                val catalog = (link.command("capability.models") as JSONObject).catalog()
                if (isActive && client === link && key == current) modelCatalog = catalog
            } catch (_: Exception) { /* Preserve the last authorized catalog on transient loss. */ }
        }
    }

    fun configure(next: ChatOptions) {
        if (busy || !online || projectClosed || next == options) return
        val previous = options
        val modelChanged = next.model != previous.model || next.providerId != previous.providerId
        val levelChanged = next.thinkingLevel != previous.thinkingLevel
        if (modelChanged && (next.providerId != modelCatalog.providerId || modelCatalog.models.none { it.id == next.model })) return
        if (levelChanged && !modelChanged && next.thinkingLevel !in selectableThinking(thinkingLevels)) return
        val sid = session?.id.orEmpty()
        val p = project?.id ?: return
        if (sid.isEmpty()) {
            if (modelChanged) {
                sessionThinking = null
            }
            options = if (modelChanged && next.thinkingLevel !in modelCatalog.supported(next.model).orEmpty())
                next.copy(thinkingLevel = null) else next
            return
        }
        load { link ->
            when {
                modelChanged -> {
                    link.command("session.setModel", p, sid, obj("model" to next.model, "provider" to next.providerId))
                    sessionThinking = null
                    // The desktop adapts thinking to the new model; display the acknowledged snapshot.
                    options = next.copy(thinkingLevel = null)
                }
                levelChanged -> {
                    link.command("session.setThinking", p, sid, obj("level" to next.thinkingLevel))
                    options = next
                }
                else -> {
                    link.command("session.setPermission", p, sid, obj("mode" to next.permission.wire()))
                    options = next
                }
            }
            if (modelChanged || levelChanged) applySnapshot(link.command("session.snapshot", p, sid) as JSONObject)
        }
    }
    override fun onCleared() { client?.close() }
}
