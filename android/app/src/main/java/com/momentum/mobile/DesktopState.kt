package com.momentum.mobile

import android.app.Application
import android.os.SystemClock
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import org.json.JSONArray
import org.json.JSONObject

data class PcItem(val id: String, val name: String, val running: Boolean = false,
    val updatedAt: Long = 0L, val awaitingInput: Boolean = false)
data class PcLine(val user: Boolean, val text: String, val attachments: List<PcAttachment> = emptyList(), val stableKey: String = "",
                  val execution: ExecutionSummary? = null, val files: List<SessionFileRef> = emptyList())
private fun JSONArray.rows() = (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONArray.strings() = (0 until length()).mapNotNull { opt(it) as? String }
private fun JSONObject.textOrNull(key: String) = (opt(key) as? String)?.takeIf { it.isNotBlank() }
private val replyBoundaries = setOf("turn_start", "turn_end", "error", "message", "message_start")
private val taskBoundaries = setOf("turn_start", "turn_end", "error", "waiting_user")
private val taskEvents = setOf("agent:exit", "agent:ask-request", "agent:ask-closed", "session:list-changed")
private fun JSONObject.replyText() = optJSONArray("blocks")?.rows().orEmpty()
    .filter { it.optString("type") == "text" }.joinToString("\n") { it.optString("text") }

private fun JSONObject.catalog(): PhoneModelCatalog {
    val features = optJSONObject("features")
    val directory = optJSONArray("providers")?.rows().orEmpty().mapNotNull { entry ->
        val providerId = entry.textOrNull("id") ?: return@mapNotNull null
        val models = entry.optJSONArray("models")?.rows().orEmpty().mapNotNull model@ { row ->
            val id = row.textOrNull("id") ?: return@model null
            PhoneModel(id, row.textOrNull("name") ?: id, row.optJSONArray("thinkingLevels")?.strings())
        }
        PhoneProvider(providerId, entry.textOrNull("name") ?: providerId, entry.textOrNull("currentModel"), models)
    }
    return phoneCatalog(textOrNull("currentProvider"), directory, features?.optBoolean("sessionProviders") == true,
        features?.optBoolean("autoReview") == true)
}
// Older desktop versions omit status; archivedAt is already present in protocol v1.
private fun JSONArray.activeSessions() = rows().filter { it.optLong("archivedAt", 0L) == 0L }.map {
    PcItem(it.getString("sessionId"), it.optString("title").ifBlank { "未命名会话" },
        running = it.optString("status") == "running", updatedAt = it.optLong("updatedAt"),
        awaitingInput = it.optBoolean("awaitingInput"))
}

internal fun conversationReadCommand(sessionId: String) =
    if (sessionId.isEmpty()) "session.create" else "session.snapshot"

internal fun toggleExpandedProject(ids: Set<String>, projectId: String): Set<String> =
    if (projectId in ids) ids - projectId else ids + projectId

internal fun reconnectDelayMillis(failures: Int): Long =
    (1_000L shl failures.coerceIn(0, 5)).coerceAtMost(30_000L)

// 短暂连接后立即掉线仍算连续失败。稳定跨过两个心跳周期再恢复快速首重试。
internal class ConnectionBackoff {
    private var failures = 0
    private var connectedAt: Long? = null
    fun connected(now: Long) { connectedAt = now }
    fun interrupted(now: Long): Long {
        if (connectedAt?.let { now - it >= 30_000L } == true) failures = 0
        connectedAt = null
        val delay = reconnectDelayMillis(failures)
        failures = (failures + 1).coerceAtMost(5)
        return delay
    }
}
// 运行中的元数据快照可能已赶上事件游标，但 SDK 尚未把正文落盘或补入缓冲。
internal fun retainPartial(running: Boolean, partial: Boolean, hasBoundary: Boolean, received: String, saved: String?) =
    running && partial && !hasBoundary && received.isNotBlank() && received != saved

internal fun remainingDraft(submitted: String, current: String): String = current.removePrefix(submitted)

// 回执只能清除一直保留着的原文。清空重输或覆盖选区后，即使又以相同文字开头，也属于新草稿。
internal class DraftReceipt(val owner: Pair<String?, String?>, private val submitted: String) {
    private var intact = true

    fun edited(text: String, replacedFrom: Int?) {
        if (intact && (replacedFrom != null && replacedFrom < submitted.length || !text.startsWith(submitted))) {
            intact = false
        }
    }

    fun remaining(text: String): String = if (intact) remainingDraft(submitted, text) else text
}

class DesktopState(app: Application) : AndroidViewModel(app) {
    private val vault = DesktopVault(app)
    private var connection: Job? = null
    private var client: DesktopLink? = null
    // 断线不等于撤销。已经下载并点过保存的文件属于当前会话，换授权或失去访问权才清掉。
    internal var fileAccessGeneration by mutableIntStateOf(0)
        private set
    internal fun fileLink(): DesktopLink? = client?.takeIf { online && !unavailable }
    internal val execution = ExecutionTracker()
    internal var contextUsage by mutableStateOf(PhoneContext())
        private set
    internal var sessionStatsAvailable by mutableStateOf(false)
        private set
    internal val archives = ProjectArchives(viewModelScope) { client?.takeIf { online } }
    internal var drawerProjectId by mutableStateOf<String?>(null)
        private set

    fun rememberDrawerProject() {
        val id = project?.id ?: return
        drawerProjectId = id
        expandedProjects = expandedProjects + id
    }

    internal fun afterRestore(target: PcItem, restored: ArchivedTitle, onRemote: (PcItem, PcItem) -> Unit) {
        if (!online || !drawerVisible || projects.none { it.id == target.id }) return
        recentConversations.remove(WorkRef(target.id, restored.id))
        val item = PcItem(restored.id, restored.title)
        val rows = folderSessions[target.id].orEmpty()
        if (rows.none { it.id == restored.id }) folderSessions[target.id] = listOf(item) + rows
        queueFolders(setOf(target.id))
        if (canNavigate) onRemote(target, item)
    }
    private var operation: Job? = null
    private var updates: Job? = null
    private var modelRefresh: Job? = null
    private var listPoll: Job? = null
    private var homePoll: Job? = null
    private var homeVisible = false
    internal var homeSnapshot by mutableStateOf<HomeOverview?>(null)
        private set
    var homeSyncing by mutableStateOf(false)
        private set
    var homePartial by mutableStateOf(false)
        private set
    fun retryHome() {
        if (homeSyncing) return
        homePoll?.cancel()
        homePoll = null
        syncHome()
    }
    private var device: JSONObject? = null
    private var queuedPairing: String? = null
    var deviceReady by mutableStateOf(false)
        private set
    private var foreground = false
    private var drawerVisible = false
    private var visibleFolders = emptySet<String>()
    private val pendingFolders = linkedSetOf<String>()
    private val summaryRequests = mutableMapOf<String, Deferred<List<PcItem>>>()
    private var projectsReadAt = 0L
    private val folderWake = Channel<Unit>(Channel.CONFLATED)
    private val folderSessions = mutableStateMapOf<String, List<PcItem>>()
    private val folderLoading = mutableStateMapOf<String, Boolean>()
    private val folderErrors = mutableStateMapOf<String, Boolean>()
    var expandedProjects by mutableStateOf(emptySet<String>())
        private set
    private var dirty = false
    var uploadProgress by mutableStateOf<Int?>(null)
        private set
    private var sendingKey: Pair<String?, String?>? = null
    private val uncertain = mutableStateMapOf<Pair<String?, String?>, Boolean>()
    var paired by mutableStateOf(false)
    var online by mutableStateOf(false)
    var status by mutableStateOf("连接电脑")
    var name by mutableStateOf("")
    var error by mutableStateOf<String?>(null)
    var code by mutableStateOf("")
    var connecting by mutableStateOf(false)
    var pairingInProgress by mutableStateOf(false)
        private set
    var retrying by mutableStateOf(false)
        private set
    var retryAt by mutableLongStateOf(0L)
        private set
    var projects by mutableStateOf(emptyList<PcItem>())
    var project by mutableStateOf<PcItem?>(null)
    var session by mutableStateOf<PcItem?>(null)
    internal var question by mutableStateOf<TaskQuestions?>(null)
        private set
    var chatViewGeneration by mutableIntStateOf(0)
        private set
    var lines by mutableStateOf(emptyList<PcLine>())
    var liveText by mutableStateOf("")
        private set
    private var streamSequence = -1L
    private val recentConversations = RecentConversations()
    private var pendingReply: String? = null
    private var receivingPartial = false
    private var paint: Job? = null
    private fun resetReply() {
        receivingPartial = false
        paint?.cancel()
        paint = null
        pendingReply = null
        liveText = ""
    }
    private fun displayReply(text: String, partial: Boolean) {
        receivingPartial = partial
        if (!partial || liveText.isEmpty()) {
            paint?.cancel()
            paint = null
            pendingReply = null
            liveText = text
            return
        }
        pendingReply = text
        if (paint?.isActive == true) return
        paint = viewModelScope.launch {
            // 首个片段和结束帧立即展示，其余合并同一短时间片内的累积文本。
            delay(32)
            pendingReply?.let { liveText = it }
            pendingReply = null
        }
    }
    var options by mutableStateOf(ChatOptions())
    var modelCatalog by mutableStateOf(PhoneModelCatalog())
        private set
    private var sessionThinking by mutableStateOf<List<String>?>(null)
    val thinkingLevels: List<String>?
        get() = sessionThinking ?: modelCatalog.model(options)?.thinkingLevels
    var catalogLoading by mutableStateOf(false)
        private set
    var catalogFailed by mutableStateOf(false)
        private set
    internal var settingNotice by mutableStateOf<SettingNotice?>(null)
        private set
    var savingSetting by mutableStateOf(false)
        private set

    fun dismissSettingNotice() { settingNotice = null }
    private fun cancelCatalog() {
        modelRefresh?.cancel()
        modelRefresh = null
        catalogLoading = false
    }

    private fun resetSettingUi() {
        cancelCatalog()
        catalogFailed = false
        savingSetting = false
        settingNotice = null
    }

    var busy by mutableStateOf(false)
    var unavailableReason by mutableStateOf<String?>(null)
        private set
    val unavailable get() = unavailableReason != null
    private var opening by mutableStateOf<Pair<String, String>?>(null)
    val canNavigate get() = online && (!busy || opening != null)
    val navigating get() = opening != null
    private var historyLimit = INITIAL_HISTORY
    private var confirmedHistoryLimit = INITIAL_HISTORY
    private var pagedHistory = false
    private var hasPrefix = false
    private var olderRead: Job? = null
    private var historyAnchor: String? = null
    var hasEarlierMessages by mutableStateOf(false)
        private set
    var loadingEarlierMessages by mutableStateOf(false)
        private set
    var olderPageError by mutableStateOf<String?>(null)
        private set
    private fun cancelOlderRead() {
        olderRead?.cancel()
        olderRead = null
        loadingEarlierMessages = false
    }

    private fun resetHistoryWindow() {
        cancelOlderRead()
        historyLimit = INITIAL_HISTORY
        confirmedHistoryLimit = INITIAL_HISTORY
        historyAnchor = null
        pagedHistory = false
        hasPrefix = false
        hasEarlierMessages = false
        olderPageError = null
        question = null
    }

    private suspend fun readLatest(link: DesktopLink, projectId: String, sid: String): JSONObject {
        val requested = historyLimit
        val (actual, response) = readHistoryWithinBudget(requested) { count ->
            link.command("session.snapshot", projectId, sid, obj("view" to "android", "sessionFiles" to true,
                "historyLimit" to count, "historyAnchor" to historyAnchor?.takeIf { count == requested })) as JSONObject
        }
        currentCoroutineContext().ensureActive()
        if (client === link && key == (projectId to sid)) {
            confirmedHistoryLimit = actual
            if (historyLimit == requested) {
                historyLimit = actual
                if (actual < requested) historyAnchor = null
            }
        }
        return response
    }

    fun loadEarlierMessages() {
        if (!foreground || !online || busy || unavailable || !hasEarlierMessages || loadingEarlierMessages) return
        val link = client ?: return
        val p = project?.id ?: return
        val sid = session?.id?.takeIf(String::isNotBlank) ?: return
        val before = lines.firstOrNull()?.stableKey ?: return
        olderPageError = null
        loadingEarlierMessages = true
        if (!pagedHistory || before.startsWith("legacy:")) {
            historyAnchor = before
            historyLimit = (maxOf(confirmedHistoryLimit, lines.size).toLong() + INITIAL_HISTORY).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            scheduleRefresh()
            return
        }
        val generation = fileAccessGeneration
        olderRead = viewModelScope.launch {
            fun current() = isActive && client === link && key == (p to sid) && generation == fileAccessGeneration
            try {
                val (_, page) = readHistoryWithinBudget(INITIAL_HISTORY) { count ->
                    link.command("session.snapshot", p, sid, obj("view" to "android", "sessionFiles" to true,
                        "historyBeforeId" to before, "historyPageSize" to count)) as JSONObject
                }
                val meta = page.optJSONObject("history")
                if (meta?.textOrNull("beforeId") != before) throw LinkError("历史定位已改变", "HISTORY_ANCHOR_MISSING")
                val entries = page.getJSONArray("messages")
                val segment = withContext(Dispatchers.Default) { parseSnapshotLines(entries) }
                if (!current()) return@launch
                val combined = prependHistoryPage(lines, before, segment)
                if (combined == null || segment.isEmpty() && meta.optBoolean("hasEarlier")) {
                    throw LinkError("历史定位已改变", "HISTORY_ANCHOR_MISSING")
                }
                lines = combined
                hasEarlierMessages = meta.optBoolean("hasEarlier")
                hasPrefix = true
            } catch (e: Exception) {
                if (!current()) return@launch
                when {
                    e is LinkError && e.unavailable -> accessLost(e.detail)
                    e is LinkError && e.code == "HISTORY_ANCHOR_MISSING" -> {
                        hasPrefix = false
                        settingNotice = SettingNotice("会话历史有变动，正在刷新最新消息")
                        scheduleRefresh()
                    }
                    e is LinkError && e.code == "HISTORY_TOO_LARGE" -> olderPageError = "单条消息过大，请在电脑上查看"
                    else -> olderPageError = "更早消息未加载，点此重试"
                }
            } finally {
                if (current()) {
                    loadingEarlierMessages = false
                    olderRead = null
                }
            }
        }
    }

    val loadingConversation get() = opening != null && project?.id == opening?.first && session?.id == opening?.second
    fun isOpening(projectId: String, sessionId: String) = opening == (projectId to sessionId)
    private var catalogLoaded = false
    private var releaseSupported = false
    private var presence: Job? = null
    private val drafts = mutableStateMapOf<Pair<String?,String?>,String>()
    internal var draftPersistence: DraftPersistence? = null
        private set

    internal fun installDraftPersistence(store: DraftPersistence) {
        if (draftPersistence == null && !deviceReady) draftPersistence = store
    }

    private suspend fun restoreDrafts(id: String) {
        val store = draftPersistence ?: return
        val saved = store.open(id)
        if (device?.optString("deviceId") != id) return
        for (entry in saved) {
            val owner = entry.ref.projectId to entry.ref.sessionId
            if (entry.text.isNotEmpty()) drafts[owner] = entry.text
            if (entry.unconfirmed) uncertain[owner] = true
            if (owner.second.isEmpty() && entry.model != null) {
                // 显式高权限不会随进程重建恢复。旧版只读也不得被提升。
                draftOptions[owner.first] = ChatOptions(entry.model,
                    if (entry.readOnly) Permission.ReadOnly else Permission.Standard, entry.level, entry.provider)
            }
        }
    }

    private fun rememberDraft(owner: Pair<String?, String?> = key, pending: Boolean = false) {
        val store = draftPersistence ?: return
        val pid = owner.first ?: return
        val sid = owner.second ?: return
        val choice = if (sid.isEmpty()) draftOptions[pid] else null
        store.replace(SavedDraft(WorkRef(pid, sid), drafts[owner].orEmpty(),
            pending || uncertain[owner] == true || sendingKey == owner,
            choice?.model, choice?.providerId, choice?.thinkingLevel, choice?.permission == Permission.ReadOnly))
    }

    private fun discardArchivedDraft(ref: WorkRef) {
        val store = draftPersistence ?: return
        val target = ref.projectId to ref.sessionId
        drafts.remove(target)
        pendingAttachments.remove(target)
        uncertain.remove(target)
        store.replace(SavedDraft(ref, "", false))
    }
    // 新会话与草稿正文共享生命周期，只在当前配对设备内按项目暂存，首条消息确认后清除。
    private val draftOptions = mutableMapOf<String, ChatOptions>()
    private val pendingAttachments = mutableStateMapOf<Pair<String?,String?>,List<DraftAttachment>>()
    private val key get() = project?.id to session?.id
    val sendUnconfirmed get() = uncertain[key] == true
    private var pendingDraft: DraftReceipt? = null
    val draft: String get() = drafts[key].orEmpty()

    // 列表只提供仍在本配对项目内的会话入口，不复制草稿、附件正文或文件名。
    internal fun draftTargets(): List<Pair<PcItem, PcItem>> =
        (drafts.keys + pendingAttachments.keys).mapNotNull { owner ->
            if (drafts[owner].isNullOrBlank() && pendingAttachments[owner].isNullOrEmpty()) return@mapNotNull null
            val target = projects.find { it.id == owner.first } ?: return@mapNotNull null
            val sid = owner.second ?: return@mapNotNull null
            val row = if (sid.isEmpty()) PcItem("", "新会话")
                else folderSessions[target.id]?.find { it.id == sid } ?: session?.takeIf { key == owner }
            target to (row ?: return@mapNotNull null)
        }

    fun editDraft(text: String, replacedFrom: Int?) {
        val current = key
        pendingDraft?.takeIf { it.owner == current }?.edited(text, replacedFrom)
        drafts[current] = text
        rememberDraft(current, pendingDraft?.owner == current)
    }
    val attachments: List<DraftAttachment>
        get() = pendingAttachments[key].orEmpty()
    fun setAttachments(items: List<DraftAttachment>) {
        if (items.isEmpty()) pendingAttachments.remove(key) else pendingAttachments[key] = items
    }
    internal val notifications = TaskNotifications(app, viewModelScope)
    internal val assistant = PhoneAssistant(viewModelScope)
    private var taskPoll: Job? = null
    private val taskWake = Channel<Unit>(Channel.CONFLATED)
    private val reconnectGate = ReconnectGate()
    private var visibilityChangedAt = SystemClock.elapsedRealtime()
    private var linkAttempt = 0
    private fun mayConnect() = foreground || TaskMessageService.running
    private fun traceLink(event: String) {
        if (BuildConfig.DEBUG) {
            val time = SystemClock.elapsedRealtime()
            android.util.Log.i("MomentumLink",
                "ms=$time attempt=$linkAttempt foreground=$foreground stateMs=${time - visibilityChangedAt} service=${TaskMessageService.running} $event")
        }
    }
    private var activityRevision = 0L
    init {
        // Android Keystore 可能首次初始化，不能让文件读取和密钥操作阻塞 Activity 首屏。
        viewModelScope.launch {
            val loaded = withContext(Dispatchers.IO) { runCatching { vault.load() } }
            device = loaded.getOrNull()
            device?.getString("deviceId")?.let { restoreDrafts(it) }
            if (loaded.isSuccess && device == null) draftPersistence?.erase()
            paired = device != null
            name = device?.optString("pcName").orEmpty()
            notifications.bind(device?.optString("deviceId"))
            deviceReady = true
            val request = queuedPairing
            queuedPairing = null
            if (request != null || paired) connect(request)
            else if (loaded.isFailure) error = "未能读取本机配对记录，请解锁手机后重试或重新配对。"
        }
    }

    fun enableTaskNotifications(value: Boolean): Boolean {
        if (!notifications.enable(value)) return false
        if (value && online) {
            folderSessions.forEach { (p, rows) -> notifications.refresh(p, rows) }
            project?.id?.let { p -> session?.let { notifications.update(p, it, true) } }
        }
        taskWake.trySend(Unit)
        return true
    }

    // 只轮询已观察到运行或待答的项目，不遍历全部历史，不切换电脑或手机的会话订阅。
    private fun watchTasks(link: DesktopLink) {
        taskPoll?.cancel()
        taskPoll = viewModelScope.launch {
            while (isActive && client === link && online) {
                if (!notifications.enabled || notifications.watchedProjects.isEmpty()) {
                    taskWake.receive()
                    continue
                }
                val triggered = withTimeoutOrNull(if (foreground) 8_000L else 12_000L) { taskWake.receive() }
                if (triggered != null) delay(450)
                if (!notifications.enabled || !online || client !== link) continue
                for (p in notifications.watchedProjects) {
                    if (!notifications.enabled || !online || client !== link) break
                    if (foreground && drawerVisible && p in visibleFolders && p in expandedProjects) continue
                    val revision = activityRevision
                    try {
                        val rows = readSessions(link, p)
                        ensureActive()
                        if (client !== link || revision != activityRevision || !notifications.enabled) continue
                        if (p !in notifications.watchedProjects) continue
                        updateFolder(p, rows)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: LinkError) {
                        if (e.unavailable) notifications.refresh(p, emptyList())
                    } catch (_: Exception) {
                        // 暂时失联不等于任务完成；下次轮询或重连再确认。
                        notifications.interrupted()
                    }
                }
            }
        }
    }

    private fun trackCurrent() {
        val p = project?.id ?: return
        val item = session ?: return
        activityRevision++
        notifications.update(p, item, true)
        if (item.running || item.awaitingInput) taskWake.trySend(Unit)
    }

    fun setForeground(value: Boolean) {
        if (!value) draftPersistence?.flush()
        if (value == foreground) return
        foreground = value
        visibilityChangedAt = SystemClock.elapsedRealtime()
        traceLink("visibility")
        if (value) reconnectGate.resumeNow()
        notifications.setVisible(value)
        assistant.inForeground(value)
        if (value && notifications.enabled) taskWake.trySend(Unit)
        updatePresence()
        if (value && online) {
            if (opening == null) scheduleRefresh()
            if (drawerVisible) queueFolders(visibleFolders)
        }
        syncHome()
    }

    var searchLoading by mutableStateOf(false)
        private set
    val searchPartial: Boolean get() = folderErrors.isNotEmpty()

    // 输入后优先搜索已同步的标题。仅补齐缺失项目，不请求正文、归档或打开电脑窗口。
    suspend fun fetchSearchTitles() {
        val desktop = client ?: return
        searchLoading = true
        try {
            delay(180)
            for (p in projects) {
                currentCoroutineContext().ensureActive()
                if (!foreground || !online || client !== desktop || !drawerVisible) return
                if (folderSessions[p.id] != null && folderErrors[p.id] != true || folderLoading[p.id] == true) continue
                operation?.join()
                try {
                    val rows = readSessions(desktop, p.id)
                    currentCoroutineContext().ensureActive()
                    if (client === desktop && projects.any { it.id == p.id } && drawerVisible) {
                        updateFolder(p.id, rows)
                    }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) {
                    if (client === desktop && drawerVisible) {
                        folderErrors[p.id] = true
                    }
                }
            }
        } finally { searchLoading = false }
    }

    fun folderItems(id: String): List<PcItem>? = folderSessions[id]

    // 只接受当前配对、当前目录中仍可见的项目和会话。等待回执时不移除原行。
    internal suspend fun changeSessionTitleOrArchive(target: PcItem, row: PcItem, title: String?): String? {
        val link = client?.takeIf { online && !busy && drawerVisible }
            ?: return "连接暂不可用，请稍后重试"
        val projectId = target.id
        val item = folderSessions[projectId]?.find { it.id == row.id && it.id.isNotBlank() }
            ?: return "会话列表已变化，请关闭后重新选择"
        if (item.running || item.awaitingInput) return "请等任务结束后再操作"
        if (title != null && !validSessionName(title)) return "名称需为 1 到 200 个字符"
        if (item.name != row.name) return "会话已改名，请重新打开菜单"
        val name = title?.trim()
        val archive = name == null
        val reply = try {
            if (name == null) link.command("session.archive", projectId, item.id, obj("archived" to true))
            else link.command("session.rename", projectId, item.id, obj("title" to name))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: LinkError) {
            return e.detail
        } catch (_: Exception) {
            return "操作未确认，请刷新会话列表后核对"
        }
        currentCoroutineContext().ensureActive()
        if (link !== client || !online || (reply as? JSONObject)?.optBoolean("ok") != true) {
            return "电脑未确认本次更改，原列表已保留"
        }
        if (projects.none { it.id == projectId }) return "项目已不可用"
        val original = folderSessions[projectId].orEmpty()
        // 已在传输的摘要可能早于回执。将这些结果留给下一轮刷新纠正，不能覆盖刚确认的值。
        summaryRequests.remove(projectId)
        val rows = if (name == null) original.filterNot { it.id == item.id }
            else original.map { if (it.id == item.id) it.copy(name = name) else it }
        updateFolder(projectId, rows)
        if (archive) {
            discardArchivedDraft(WorkRef(projectId, item.id))
            recentConversations.remove(WorkRef(projectId, item.id))
            if (archives.projectId == projectId) archives.close()
            if (key == (projectId to item.id)) leave()
        }
        queueFolders(setOf(projectId))
        return null
    }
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
                        refreshProjects(link, useRecent = true)
                    } catch (e: CancellationException) { throw e }
                    catch (_: Exception) {
                        homePartial = true
                        homeSyncing = false
                        delay(15_000)
                        continue
                    }
                    // 文件夹可独立刷新，卡组等这一轮所有项目都有结果再原子替换。
                    val refreshed = mutableSetOf<String>()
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
                                refreshed.add(id)
                            }
                        } catch (e: CancellationException) { throw e }
                        catch (_: Exception) { /* 其余项目仍可展示，失败的项目不报作已完成。 */ }
                    }
                    ensureActive()
                    if (client !== link || !homeVisible || drawerVisible || !foreground || !online) break
                    val data = projects.filter { it.id in refreshed }.flatMap { item ->
                        folderSessions[item.id].orEmpty().map { HomeSession(item, it) }
                    }
                    val overview = withContext(Dispatchers.Default) { homeOverview(data) }
                    if (client !== link || !online || projects.map { it.id } != visible) continue
                    homePartial = refreshed.size < visible.size
                    homeSnapshot = overview
                    homeSyncing = false
                    delay(15_000)
                }
            } finally { if (homePoll === coroutineContext[Job]) homeSyncing = false }
        }
    }

    fun setDrawerVisible(value: Boolean) {
        drawerVisible = value
        if (value) {
            rememberDrawerProject()
            queueFolders(visibleFolders)
        } else {
            drawerProjectId = null
            archives.close()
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
        else {
            if (archives.projectId == target.id) archives.close()
            pendingFolders.remove(target.id)
        }
    }

    fun retryFolder(target: PcItem) {
        val link = client ?: return
        if (!online || !drawerVisible || isFolderLoading(target.id)) return
        val id = target.id
        folderErrors.remove(id)
        if (id in expandedProjects) {
            queueFolders(setOf(id))
            return
        }
        // 搜索中的展开状态与普通列表独立，重试不改变浏览时的折叠状态。
        folderLoading[id] = true
        viewModelScope.launch {
            try {
                val rows = readSessions(link, id)
                if (client === link && online && drawerVisible && projects.any { it.id == id }) updateFolder(id, rows)
            } catch (_: Exception) {
                if (isActive && client === link) folderErrors[id] = true
            } finally {
                if (client === link) folderLoading.remove(id)
            }
        }
    }

    private fun cancelOperations(recover: Boolean = false) {
        execution.clear()
        archives.close()
        taskPoll?.cancel()
        taskPoll = null
        projectsReadAt = 0L
        val reads = summaryRequests.values.toList()
        summaryRequests.clear()
        reads.forEach { it.cancel() }
        notifications.interrupted(recover)
        assistant.attach(null)
        recentConversations.clear()
        paint?.cancel()
        pendingReply = null
        receivingPartial = false
        updates?.cancel()
        updates = null
        listPoll?.cancel()
        listPoll = null
        homePoll?.cancel(); homePoll = null
        homeSnapshot = null; homeSyncing = false; homePartial = false
        cancelOlderRead()
        // 连接中断后不重复申请失败的大窗口，兼容不支持独立分页的旧电脑。
        historyLimit = minOf(confirmedHistoryLimit, INITIAL_HISTORY)
        historyAnchor = null
        folderLoading.clear()
        sendingKey?.let { uncertain[it] = true }
        sendingKey = null
        pendingDraft = null
        uploadProgress = null
        operation?.cancel()
        operation = null
        opening = null
        loadingEarlierMessages = false
        catalogLoaded = false
        sessionStatsAvailable = false
        contextUsage = PhoneContext()
        modelCatalog = PhoneModelCatalog()
        val interrupted = savingSetting
        resetSettingUi()
        if (interrupted) settingNotice = SettingNotice("连接中断，更改未确认，恢复后以电脑端为准", failed = true)
        streamSequence = -1L
        releaseSupported = false
        presence?.cancel()
        dirty = false
        busy = false
    }

    private fun clearDeviceWorkspace() {
        draftPersistence?.erase()
        notifications.reset()
        notifications.bind(null)
        assistant.forget()
        leave()
        projects = emptyList()
        drawerProjectId = null
        expandedProjects = emptySet()
        pendingFolders.clear()
        folderSessions.clear()
        folderLoading.clear()
        folderErrors.clear()
        drafts.clear()
        draftOptions.clear()
        pendingAttachments.clear()
        uncertain.clear()
        modelCatalog = PhoneModelCatalog()
        sessionThinking = null
        options = ChatOptions()
    }

    fun removePairing() {
        val original = device ?: return
        viewModelScope.launch {
            val revoked = try {
                withTimeoutOrNull(3_000L) { assistant.revokeBeforeRemoval() } == true
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { false }
            if (device !== original) return@launch
            stop(true)
            if (!revoked) error = "已移除本机配对。未确认 Mlin 授权是否撤销，请在电脑「连接手机」中核对。"
        }
    }

    fun stop(forget: Boolean = false) {
        fileAccessGeneration++
        queuedPairing = null
        connection?.cancel()
        connection = null
        online = false
        cancelOperations()
        client?.close()
        client = null
        connecting = false
        pairingInProgress = false
        retrying = false
        retryAt = 0L
        code = ""
        if (forget) {
            clearDeviceWorkspace()
            vault.clear()
            device = null
            paired = false
            name = ""
        }
        status = if (paired) "已断开 · $name" else "连接电脑"
    }

    fun connect(uri: String? = null) {
        if (!deviceReady) { queuedPairing = uri; return }
        if (uri == null && connection?.isActive == true) {
            if (retrying && !online) reconnectGate.resumeNow()
            return
        }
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
                    currentCoroutineContext().ensureActive()
                    vault.save(saved)
                    // A new pairing is a distinct authorization scope even for identical project IDs.
                    // Preserve the old pairing until the handshake AND credential save succeed.
                    clearDeviceWorkspace()
                    device = saved
                    restoreDrafts(saved.getString("deviceId"))
                    currentCoroutineContext().ensureActive()
                    notifications.bind(saved.getString("deviceId"))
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
            val backoff = ConnectionBackoff()
            var nextDelay = 0L
            while (isActive) {
                reconnectGate.await(nextDelay, ::mayConnect)
                ensureActive()
                retryAt = 0L
                val link = DesktopLink()
                client = link
                linkAttempt++
                traceLink("opening")
                try {
                    link.listen(credential, ::mayConnect, {
                        traceLink("authenticated")
                        backoff.connected(SystemClock.elapsedRealtime())
                        connecting = false
                        retrying = false
                        online = true
                        status = "已连接 · $name"
                        // The new authenticated link must restore subscriptions and snapshots,
                        // not just the project picker. Never replay a mutation such as session.send.
                        val restoring = project?.id?.let { p -> session?.id?.let { p to it } }
                        load(restoring) { restore(it) }
                        pollVisibleFolders(link)
                        watchTasks(link)
                        if (notifications.watchedProjects.isNotEmpty()) taskWake.trySend(Unit)
                        assistant.attach(link)
                        syncHome()
                    }, ::onEvent)
                } catch (e: Exception) {
                    if (!isActive) return@launch
                    traceLink("closed reason=${linkFailureKind(e)}")
                    if (e is ConnectionReplaced) {
                        // 同一设备已有更新的连接。旧实例停止争抢，仍允许用户主动连接。
                        stop()
                        status = "当前连接已由新窗口接管"
                        error = "另一窗口已连接此电脑。需要时可在设备管理中重新连接。"
                        return@launch
                    }
                    if (e is ConnectionDisabled) {
                        stop()
                        status = "电脑端已暂停手机访问"
                        error = "请先在电脑上开启 App 访问，再重新连接"
                        return@launch
                    }
                    if (e is Revoked) {
                        stop(true)
                        error = "配对已失效，请重新扫码"
                        return@launch
                    }
                } finally {
                    if (client === link) {
                        online = false
                        cancelOperations(recover = isActive)
                        client = null
                    }
                    link.close()
                }
                if (!isActive) break
                // Each attempt has a new socket, nonce, sequence and authenticated hello.
                connecting = true
                retrying = true
                status = "连接中断，正在自动重连…"
                // 系统收回后台网络后避免在锁屏期间反复握手，点开通知时直接唤醒。
                val now = SystemClock.elapsedRealtime()
                nextDelay = backoff.interrupted(now)
                retryAt = now + nextDelay
                traceLink("retry delayMs=$nextDelay")
            }
        }
    }

    private suspend fun readSessions(link: DesktopLink, p: String): List<PcItem> {
        currentCoroutineContext().ensureActive()
        if (link !== client) throw LinkInterrupted()
        summaryRequests[p]?.let { return it.await() }
        // 首页、侧栏搜索、任务跟踪同时读取同一项目时共享正在传输的摘要。
        val read = viewModelScope.async(start = CoroutineStart.LAZY) {
            try {
                val rows = link.command("session.list", p, data = obj("summaryOnly" to true)) as JSONArray
                val parsed = withContext(Dispatchers.Default) { rows.activeSessions() }
                if (summaryRequests[p] === coroutineContext[Job]) parsed else folderSessions[p].orEmpty()
            } finally {
                if (summaryRequests[p] === coroutineContext[Job]) summaryRequests.remove(p)
            }
        }
        summaryRequests[p] = read
        return read.await()
    }

    private suspend fun refreshProjects(link: DesktopLink, useRecent: Boolean = false) {
        if (useRecent && projectsReadAt > 0 && android.os.SystemClock.elapsedRealtime() - projectsReadAt < 2_000L) return
        val latest = (link.command("project.list") as JSONArray).rows().map {
            PcItem(it.getString("id"), it.getString("name"))
        }
        currentCoroutineContext().ensureActive()
        if (client !== link || !online) return
        projectsReadAt = android.os.SystemClock.elapsedRealtime()
        projects = latest
        val visibleIds = projects.mapTo(mutableSetOf()) { it.id }
        notifications.keepProjects(visibleIds)
        recentConversations.keepProjects(visibleIds)
        expandedProjects = expandedProjects.intersect(visibleIds)
        folderSessions.keys.filterNot { it in visibleIds }.forEach { folderSessions.remove(it) }
        folderErrors.keys.filterNot { it in visibleIds }.forEach { folderErrors.remove(it) }
        homeSnapshot = homeSnapshot?.let { data ->
            HomeOverview(data.waiting.filter { it.project.id in visibleIds }, data.running.filter { it.project.id in visibleIds },
                data.recent.filter { it.project.id in visibleIds })
        }
        pendingFolders.retainAll(visibleIds)
        draftOptions.keys.retainAll(visibleIds)
        draftPersistence?.let { store ->
            drafts.keys.filter { it.first !in visibleIds }.forEach { drafts.remove(it) }
            uncertain.keys.filter { it.first !in visibleIds }.forEach { uncertain.remove(it) }
            store.retainProjects(visibleIds)
        }
        if (archives.projectId !in visibleIds) archives.close()
        if (drawerProjectId !in visibleIds) drawerProjectId = null
        if (drawerVisible) queueFolders(visibleFolders)
    }

    private suspend fun readCatalog(link: DesktopLink): PhoneModelCatalog {
        val result = link.command("capability.models", data = obj("scope" to "configured")) as JSONObject
        currentCoroutineContext().ensureActive()
        if (client === link) sessionStatsAvailable = result.optJSONObject("features")?.optBoolean("sessionStats") == true
        releaseSupported = result.optJSONObject("features")?.optBoolean("backgroundProjects") == true
        return withContext(Dispatchers.Default) { result.catalog() }
    }

    private suspend fun restore(link: DesktopLink) {
        refreshProjects(link)
        val p = project?.id ?: return
        val sid = session?.id
        val current = projects.find { it.id == p }
        if (current == null) {
            accessLost("项目已移除或目录暂不可用")
            return
        }
        project = current
        if (sid != null) readConversation(link, p, sid)
    }

    // 重新连接与首次打开复用同一条只读路径。session.create 只获取默认设置，不提交消息。
    private suspend fun readConversation(link: DesktopLink, p: String, sid: String) {
        val generation = fileAccessGeneration
        fun stillCurrent() = client === link && key == (p to sid) && generation == fileAccessGeneration
        val data = if (sid.isEmpty()) link.command(conversationReadCommand(sid), p) as JSONObject
            else readLatest(link, p, sid)
        currentCoroutineContext().ensureActive()
        if (!stillCurrent()) return
        val cache = data.optJSONObject("cache") ?: data
        val mode = cache.textOrNull("permissionMode")
        val defaults = modelCatalog.resolveDefaults(ChatOptions(cache.textOrNull("model") ?: "默认模型",
            if (mode == null) Permission.Standard else Permission.fromWire(mode),
            cache.textOrNull("thinkingLevel"), cache.textOrNull("provider")))
        val preset = if (sid.isEmpty()) draftOptions[p] else null
        options = if (preset != null && draftPersistence != null && defaults.permission == Permission.ReadOnly)
            preset.copy(permission = Permission.ReadOnly) else preset ?: defaults
        if (sid.isNotEmpty()) applySnapshot(data)
        currentCoroutineContext().ensureActive()
        if (!stillCurrent()) return
        unavailableReason = null
        if (sid.isEmpty()) releaseSubscription() else updatePresence()
        if (!catalogLoaded) refreshModelCatalog()
    }

    fun retryAccess() {
        if (!online || busy) return
        val target = project
        val item = session
        if (target != null && item != null) openFromFolder(target, item) {}
        else load { restore(it) }
    }

    // Keep the viewed session alive if the desktop user closes its tab.
    // This lease is independent of the stream and never opens a desktop view.
    private fun updatePresence() {
        presence?.cancel()
        val link = client ?: return
        val p = project?.id ?: return
        val sid = session?.id?.takeIf { it.isNotBlank() } ?: return
        if (!online || !releaseSupported || unavailable) return
        presence = viewModelScope.launch {
            do {
                try {
                    link.command("session.view", p.takeIf { foreground }, sid.takeIf { foreground },
                        obj("viewerId" to "android"))
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { /* Lease expiry is safe. */ }
                if (!foreground) return@launch
                delay(20_000)
            } while (isActive && client === link && key == (p to sid) && !unavailable)
        }
    }

    private fun releaseSubscription() {
        presence?.cancel()
        val link = client ?: return
        if (!online || !releaseSupported) return
        viewModelScope.launch {
            try {
                link.command("session.view", data = obj("viewerId" to "android", "releaseSubscription" to true))
            } catch (_: Exception) { /* Best effort. Never replay on another connection. */ }
        }
    }

    private fun updateFolder(id: String, rows: List<PcItem>) {
        folderErrors.remove(id)
        val wasIdle = notifications.watchedProjects.isEmpty()
        notifications.refresh(id, rows)
        recentConversations.sync(id, rows)
        if (wasIdle && notifications.watchedProjects.isNotEmpty()) taskWake.trySend(Unit)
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

    private fun accessLost(reason: String) {
        fileAccessGeneration++
        contextUsage = PhoneContext()
        if (opening != null) {
            operation?.cancel()
            opening = null
            busy = false
        }
        cancelOlderRead()
        presence?.cancel()
        cancelCatalog()
        project?.id?.let { p -> session?.id?.let { sid ->
            recentConversations.remove(WorkRef(p, sid))
        } }
        lines = emptyList()
        question = null
        execution.clear()
        resetReply()
        unavailableReason = reason
    }

    private fun load(target: Pair<String, String>? = null, block: suspend (DesktopLink) -> Unit) {
        val link = client
        if (!online || link == null) return
        operation?.cancel()
        opening = target
        busy = true
        operation = viewModelScope.launch {
            try { block(link) }
            catch (e: Exception) {
                // Transport loss is handled once by the connection loop; don't stack modal errors.
                if (isActive && online && e !is LinkInterrupted) {
                    if (target != null && key == target) {
                        if (e is LinkError && e.unavailable) accessLost(e.detail)
                        else unavailableReason = (e as? LinkError)?.detail ?: "会话加载失败，请重试"
                    } else if (target == null && session != null && e is LinkError && e.unavailable) {
                        accessLost(e.detail)
                    } else error = (e as? LinkError)?.detail ?: "操作未确认，请刷新会话后检查结果"
                }
            } finally {
                if (isActive) { busy = false; opening = null }
            }
        }
    }
    fun cancelOpening() {
        if (opening == null) return
        operation?.cancel()
        opening = null
        busy = false
        // The discarded request may already have switched the server's subscription.
        if (session?.id.isNullOrBlank()) releaseSubscription() else scheduleRefresh()
    }

    fun leave() {
        if (session != null || opening != null) releaseSubscription()
        contextUsage = PhoneContext()
        opening = null
        resetSettingUi()
        sendingKey?.let { uncertain[it] = true }
        sendingKey = null
        pendingDraft = null
        uploadProgress = null
        operation?.cancel()
        updates?.cancel()
        updates = null
        dirty = false
        busy = false
        unavailableReason = null
        resetHistoryWindow()
        project = null
        session = null
        execution.clear()
        resetReply()
        streamSequence = -1L
        lines = emptyList()
    }

    // Navigate locally before waiting for a potentially large desktop snapshot.
    // A newer tap supersedes only a read, never a send or settings change.
    fun openFromFolder(target: PcItem, item: PcItem, opened: () -> Unit) {
        if (!canNavigate) return
        if (isOpening(target.id, item.id)) {
            opened()
            return
        }
        if (key == (target.id to item.id) && !unavailable) {
            opened()
            return
        }
        val latest = projects.find { it.id == target.id } ?: return
        operation?.cancel()
        presence?.cancel()
        updates?.cancel()
        updates = null
        resetSettingUi()
        dirty = false
        project = latest
        resetHistoryWindow()
        unavailableReason = null
        expandedProjects = expandedProjects + target.id
        sessionThinking = null
        options = ChatOptions("默认模型", Permission.Unknown)
        contextUsage = PhoneContext()
        execution.clear()
        resetReply()
        streamSequence = -1L
        lines = recentConversations.read(target.id, item).orEmpty()
        chatViewGeneration++
        session = item
        load(target.id to item.id) { link -> readConversation(link, target.id, item.id) }
        opened()
    }

    private suspend fun applySnapshot(data: JSONObject) {
        val current = key
        val generation = fileAccessGeneration
        val entries = data.optJSONArray("messages")
        val parsed = entries?.let { withContext(Dispatchers.Default) { parseSnapshotLines(it) } }
        currentCoroutineContext().ensureActive()
        if (key != current || generation != fileAccessGeneration) return
        val item = session ?: return
        question = pendingQuestion(data, item.id)
        if (data.has("status")) {
            val updated = item.copy(running = data.optString("status") == "running",
                awaitingInput = (data.optJSONArray("pendingAsks")?.length() ?: 0) > 0)
            session = updated
            trackCurrent()
            // 已被移出列表的会话不会因迟到的状态更新重新插入。
            val id = project?.id
            if (id != null) folderSessions[id]?.let { rows ->
                folderSessions[id] = rows.map { if (it.id == updated.id) updated else it }
            }
        }
        val thinking = data.optJSONObject("thinking")
        sessionThinking = thinking?.optJSONArray("available")?.strings()
        val cache = data.optJSONObject("cache")
        val actual = cache?.textOrNull("model") ?: options.model
        val provider = cache?.textOrNull("provider") ?: options.providerId
        val same = actual == options.model && provider == options.providerId
        if (!same || contextUsage.percent == null) {
            // 旧缓存中的 0 是初始占位；只有明确上报的 0 才是实际零占用。
            val percent = (cache?.opt("contextUsage") as? Number)?.toDouble()?.takeIf { it.isFinite() && it > 0 }
            contextUsage = if (same) contextUsage.copy(percent = percent) else PhoneContext(percent = percent)
        }
        options = options.copy(model = actual, providerId = provider,
            permission = cache?.textOrNull("permissionMode")?.let { Permission.fromWire(it) } ?: options.permission,
            thinkingLevel = thinking?.textOrNull("level") ?: cache?.textOrNull("thinkingLevel")
                ?: options.thinkingLevel.takeIf { same })
        val cursor = data.optLong("eventSequence", -1)
        if (cursor >= streamSequence) {
            val running = session?.running == true
            val last = data.optJSONArray("bufferedEvents")?.rows()?.lastOrNull {
                it.optString("type") in replyBoundaries
            }
            val saved = parsed?.lastOrNull()?.takeIf { !it.user }?.text
            val retain = retainPartial(running, receivingPartial, last != null, pendingReply ?: liveText, saved)
            if (!retain) resetReply()
            streamSequence = cursor
            execution.restore(data)
            project?.id?.let { notifications.progress(WorkRef(it, item.id), execution.live) }
            if (running && last != null && last.optBoolean("partial") && last.optString("type") == "message") {
                val restored = last.replyText()
                if (restored.isNotBlank() && restored != saved) displayReply(restored, partial = true)
                streamSequence = maxOf(cursor, last.optLong("eventSequence", -1))
            }
        }
        if (parsed != null) {
            val meta = data.optJSONObject("history")
            val earlier = meta?.optBoolean("hasEarlier") == true
            pagedHistory = meta?.optBoolean("pageable") == true
            val merged = if (pagedHistory && hasPrefix && earlier) mergeHistoryWindow(lines, parsed) else null
            if (merged == null) {
                hasPrefix = false
                hasEarlierMessages = earlier
            }
            lines = merged ?: parsed
            val owner = project?.id
            if (owner != null) recentConversations.store(owner, session ?: item, parsed)
            olderPageError = null
            historyAnchor = if (!pagedHistory && historyLimit > INITIAL_HISTORY) parsed.firstOrNull()?.stableKey else null
        }
        if (data.optBoolean("executionRefresh")) scheduleRefresh()
    }

    private fun parseSnapshotLines(entries: JSONArray): List<PcLine> = entries.rows().mapIndexedNotNull { index, row ->
            val role = row.optString("type")
            if (role != "user" && role != "assistant") return@mapIndexedNotNull null
            val stableKey = row.textOrNull("uuid") ?: "legacy:$index:$role"
            val message = row.optJSONObject("message")
            val body = message?.opt("content") ?: row.opt("message")
            val text = when (body) {
                is JSONArray -> body.rows().filter { it.optString("type") == "text" }.joinToString("\n") { it.optString("text") }
                is String -> body
                else -> ""
            }
            val files = sessionFiles(row)
            val progress = executionSummary(row)
            if (role == "assistant") return@mapIndexedNotNull if (text.isBlank() && files.isEmpty() && progress == null) null
                else PcLine(false, text, stableKey = stableKey, execution = progress, files = files)
            val images = (body as? JSONArray)?.rows().orEmpty()
                .filter { it.optString("type") == "image" && it.opt("data") is String }
                .map { (it.optString("mimeType").ifBlank { "image/jpeg" }) to it.getString("data") }
            val details = message?.optJSONObject("details") ?: row.optJSONObject("details")
            val declared = details?.optJSONArray("attachments")?.rows().orEmpty().map {
                DeclaredAttachment(it.optString("name"), if (it.optString("kind") == "image") "image" else "doc")
            }
            userLine(text, images, declared, files)?.copy(stableKey = stableKey, execution = progress, files = files)
        }
    private fun onEvent(pid: String?, sid: String?, payload: JSONObject) {
        if (online && payload.optString("channel") == "mlin.chat.revoked") {
            assistant.revoked()
            return
        }
        if (!online || sid.isNullOrBlank()) return
        val channel = payload.optString("channel")
        val event = if (channel == "agent:stream") payload.optJSONObject("data")?.optString("type") else null
        val matches = sid == session?.id && (pid == null || pid == project?.id)
        if (notifications.enabled && (event == null || event in taskBoundaries) &&
            (matches || pid in notifications.watchedProjects)) {
            val p = pid ?: project?.id
            if (p != null && event == "error") notifications.error(WorkRef(p, sid))
            if (event in taskBoundaries || channel in taskEvents) {
                taskWake.trySend(Unit)
            }
        }
        val archived = channel == "session:list-changed" && payload.optJSONObject("data")?.optString("action") == "archived"
        if (archived) (pid ?: project?.id?.takeIf { matches })?.let { discardArchivedDraft(WorkRef(it, sid)) }
        if (matches && archived) {
            updates?.cancel()
            updates = null
            dirty = false
            accessLost("此会话已归档，请在项目中恢复")
            return
        }
        if (matches && !unavailable && event == "execution" && notifications.enabled &&
            notifications.presentation != null && !foreground) {
            val frame = payload.optJSONObject("data") ?: return
            project?.id?.let { notifications.progress(WorkRef(it, sid), executionSummary(frame)) }
            return
        }
        if (!foreground || unavailable || !matches) return
        when (payload.optString("channel")) {
            "agent:context-usage" -> {
                val data = payload.optJSONObject("data") ?: return
                val pct = (data.opt("percentage") as? Number)?.toDouble()?.takeIf { it.isFinite() && it >= 0 }
                val used = (data.opt("totalTokens") as? Number)?.toLong()?.takeIf { it > 0 || it == 0L && pct == 0.0 }
                val capacity = (data.opt("maxTokens") as? Number)?.toLong()?.takeIf { it > 0 }
                contextUsage = PhoneContext(pct, used, capacity)
                return
            }
            "agent:model-changed" -> contextUsage = PhoneContext()
            "agent:stream" -> {
                val frame = payload.optJSONObject("data") ?: return
                val seq = payload.optLong("eventSequence", -1)
                if (seq >= 0 && seq <= streamSequence) return
                streamSequence = maxOf(streamSequence, seq)
                execution.accept(frame)
                when (frame.optString("type")) {
                    "execution" -> {
                        project?.id?.let { notifications.progress(WorkRef(it, sid), execution.live) }
                        return
                    }
                    "message" -> {
                        val text = frame.opt("mobileReply") as? String
                        if (text == null) { scheduleRefresh(); return }
                        val partial = frame.optBoolean("partial")
                        if (text.isNotBlank()) displayReply(text, partial)
                        if (partial || text.isBlank() && session?.running == true) return
                    }
                    // 同一轮的工具续写也会触发 turn_start，步骤已单独增量到达。
                    "turn_start" -> if (session?.running == true) return
                    "turn_end", "error" -> receivingPartial = false
                    "user_message", "waiting_user" -> Unit
                    else -> return
                }
            }
            "agent:exit", "agent:ask-request", "agent:ask-closed", "agent:remote-settings-changed",
            "agent:thinking-level-changed", "session:list-changed" -> Unit
            else -> return
        }
        scheduleRefresh()
    }

    private fun scheduleRefresh() {
        if (session?.id.isNullOrBlank() || !online || unavailable) return
        dirty = true
        if (updates?.isActive == true) return
        updates = viewModelScope.launch {
            while (dirty) {
                if (!loadingEarlierMessages) delay(350)
                olderRead?.join()
                while (busy) operation?.join() ?: return@launch
                if (!foreground) { loadingEarlierMessages = false; return@launch }
                dirty = false
                val p = project?.id ?: return@launch
                val sid = session?.id?.takeIf { it.isNotBlank() } ?: return@launch
                val link = client ?: return@launch
                val requestedLimit = historyLimit
                try {
                    val data = readLatest(link, p, sid)
                    if (client === link && key == (p to sid)) applySnapshot(data)
                } catch (e: LinkError) {
                    if (isActive && client === link && key == (p to sid)) {
                        if (e.unavailable) accessLost(e.detail)
                        else if (loadingEarlierMessages) olderPageError = "更早消息未加载，点此重试"
                    }
                } catch (_: Exception) {
                    if (isActive && online && client === link && key == (p to sid) && loadingEarlierMessages)
                        olderPageError = "更早消息未加载，点此重试"
                }
                finally {
                    if (isActive && key == (p to sid) && olderRead == null &&
                        (historyLimit == requestedLimit || historyLimit == confirmedHistoryLimit)) loadingEarlierMessages = false
                }
            }
        }
    }
    internal fun answer(ask: TaskQuestions, choices: Map<String, List<String>>?) {
        val projectId = project?.id ?: return
        if (busy || !online || unavailable || question?.request != ask.request || ask.session != session?.id) return
        val answers = if (choices == null) JSONObject.NULL else {
            val selected = ask.answers(choices) ?: return
            JSONArray(selected.map { (id, values) -> obj("questionId" to id, "values" to JSONArray(values)) })
        }
        load { link ->
            try {
                link.command("session.answerAsk", projectId, ask.session,
                    obj("requestId" to ask.request, "answers" to answers))
                question = null
            } catch (e: LinkError) {
                if (e.code != "ASK_CLOSED") throw e
                question = null
            } finally { scheduleRefresh() }
        }
    }
    fun stopReply() {
        val p = project?.id ?: return
        val item = session ?: return
        if (busy || !online || unavailable || !item.running || item.id.isBlank()) return
        load { link ->
            try { link.command("session.abort", p, item.id) }
            finally { scheduleRefresh() }
        }
    }
    fun send() {
        val outgoing = attachments
        if (busy || !online || unavailable || (draft.isBlank() && outgoing.isEmpty()) || sendUnconfirmed) return
        if (options.permission == Permission.Unknown ||
            options.permission == Permission.AutoReview && !modelCatalog.autoReview) {
            settingNotice = SettingNotice("请先在电脑上确认权限，或更新电脑端后重新连接", failed = true)
            return
        }
        val draftSession = session?.id.isNullOrBlank()
        val choice = options
        if (draftSession && catalogLoaded && (choice.providerId == null || modelCatalog.model(choice) == null)) {
            settingNotice = SettingNotice("当前供应商或模型不可用，请重新选择", failed = true)
            refreshModelCatalog()
            return
        }
        settingNotice = null
        val text = draft
        val previous = key
        val generation = fileAccessGeneration
        load { link ->
            val p = requireNotNull(project).id
            val sid = session?.id?.takeIf { it.isNotBlank() }
            val receipt = DraftReceipt(previous, text)
            pendingDraft = receipt
            try {
                val payload = obj("text" to text, "permissionMode" to choice.permission.wire,
                    "model" to choice.model.takeUnless { it == "默认模型" }, "thinkingLevel" to choice.thinkingLevel,
                    "provider" to choice.providerId?.takeIf { sid == null && choice.model != "默认模型" })
                val response = sendWithAttachments(link, p, sid, payload, outgoing, progress = { percent ->
                    if (key == previous && client === link) uploadProgress = percent
                }) { data ->
                    if (draftPersistence != null) {
                        // 发送前写入待核对标志。进程在电脑接收与回执之间退出时不能静默重发。
                        rememberDraft(previous, pending = true)
                        if (draftPersistence?.checkpoint() != true) {
                            error = "未能安全保存发送状态，请检查手机存储后重试"
                            throw DraftCheckpointFailed()
                        }
                        currentCoroutineContext().ensureActive()
                        if (client !== link || generation != fileAccessGeneration || previous != key)
                            throw CancellationException()
                    }
                    link.command("session.send", p, sid, data) { sendingKey = previous } as JSONObject
                }
                val newId = response.getString("sessionId")
                currentCoroutineContext().ensureActive()
                if (key != previous || client !== link || fileAccessGeneration != generation) return@load
                val extra = receipt.remaining(draft)
                val submitted = outgoing.mapTo(hashSetOf()) { it.id }
                val retained = attachments.filterNot { it.id in submitted }
                drafts.remove(previous)
                pendingAttachments.remove(previous)
                uncertain.remove(previous)
                val shown = listOf(text, outgoing.joinToString(" ") { attachmentLabel(it) })
                    .filter { it.isNotBlank() }.joinToString("\n")
                // 新会话 ID 回填后，旧草稿的目录回执不能阻止新会话获取模型列表。
                if (sid == null) cancelCatalog()
                session = if (sid == null) PcItem(newId, text.ifBlank { outgoing.firstOrNull()?.name.orEmpty() }.take(32).ifBlank { "附件" },
                        running = true, updatedAt = System.currentTimeMillis())
                    else session?.copy(running = true, updatedAt = System.currentTimeMillis())
                drafts[key] = extra
                setAttachments(retained)
                execution.clear()
                recentConversations.remove(WorkRef(p, newId))
                trackCurrent()
                lines = lines + PcLine(true, shown)
                if (sid == null) {
                    draftOptions.remove(p)
                    updateCurrentRow()
                    if (catalogLoaded) updatePresence() else refreshModelCatalog()
                }
                else folderSessions[p]?.let { rows ->
                    folderSessions[p] = rows.map { if (it.id == sid) it.copy(running = true) else it }
                }
                scheduleRefresh()
            } catch (e: Exception) {
                // This may have reached the PC before the acknowledgement was lost.
                if (e is DraftCheckpointFailed) return@load
                // Preserve the draft and require explicit acknowledgement before another send.
                if (e is LinkError && e.code in setOf("INVALID_UPLOAD", "UNSUPPORTED_UPLOAD", "QUEUE_LIMIT")) {
                    settingNotice = SettingNotice(e.detail, failed = true)
                    return@load
                }
                if (e is LinkError && e.code in setOf("UNSUPPORTED_MODEL", "MODEL_UNAVAILABLE")) {
                    settingNotice = SettingNotice(e.detail, failed = true)
                    refreshModelCatalog()
                    return@load
                }
                if (paired && client === link && sendingKey == previous && e !is LinkError) uncertain[previous] = true
                throw e
            } finally {
                if (pendingDraft === receipt) {
                    pendingDraft = null
                    if (sendingKey == previous) sendingKey = null
                    if (generation == fileAccessGeneration && paired) {
                        rememberDraft(previous)
                        if (previous != key) rememberDraft()
                        draftPersistence?.flush()
                    }
                }
            }
        }
    }
    private class DraftCheckpointFailed : Exception()
    fun acknowledgeUnconfirmed() {
        uncertain.remove(key)
        rememberDraft()
        draftPersistence?.flush()
    }
    fun refreshModelCatalog() {
        val link = client ?: return
        val current = key
        if (!online || unavailable || catalogLoading) return
        catalogLoading = true
        catalogFailed = false
        modelRefresh = viewModelScope.launch {
            try {
                val catalog = readCatalog(link)
                if (isActive && client === link && key == current) {
                    modelCatalog = catalog
                    catalogLoaded = true
                    updatePresence()
                    options = catalog.resolveDefaults(options)
                }
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                if (isActive && client === link && key == current) catalogFailed = true
            } finally {
                if (isActive && client === link && key == current) catalogLoading = false
            }
        }
    }

    fun configure(next: ChatOptions) {
        fun fail(message: String) { settingNotice = SettingNotice(message, failed = true) }
        if (busy || !online || unavailable || next == options) return
        if (session?.running == true) return fail("请等当前回复结束后再修改会话设置")
        val previous = options
        val modelChanged = next.model != previous.model || next.providerId != previous.providerId
        val levelChanged = next.thinkingLevel != previous.thinkingLevel
        val enabledLevels = modelCatalog.model(next)?.thinkingLevels
        if (modelChanged && (next.providerId == null || modelCatalog.model(next) == null)) {
            refreshModelCatalog()
            return fail("供应商或模型已不可用，请重新选择")
        }
        if (levelChanged && !modelChanged && next.thinkingLevel !in selectableThinking(thinkingLevels))
            return fail("当前模型不支持该思考强度")
        if (previous.permission != next.permission && (next.permission == Permission.Unknown ||
                next.permission == Permission.AutoReview && !modelCatalog.autoReview)) return fail("请先更新电脑端再使用此权限")
        val sid = session?.id ?: return
        val p = project?.id ?: return
        val detail = when {
            modelChanged -> modelCatalog.label(next)
            levelChanged -> "思考强度 · " + thinkingLabel(next.thinkingLevel)
            else -> "会话权限 · " + next.permission.label
        }
        if (sid.isEmpty()) {
            if (modelChanged) sessionThinking = null
            options = if (modelChanged && next.thinkingLevel !in enabledLevels.orEmpty())
                next.copy(thinkingLevel = null) else next
            draftOptions[p] = options
            rememberDraft()
            settingNotice = SettingNotice("新会话将使用 $detail")
            return
        }
        // 让写操作先于新的快照；在途旧读取不能覆盖较新的选择。
        updates?.cancel()
        updates = null
        cancelOlderRead()
        settingNotice = null
        savingSetting = true
        val generation = fileAccessGeneration
        load { link ->
            try {
                val result = when {
                    modelChanged -> link.command("session.setModel", p, sid, obj("model" to next.model, "provider" to next.providerId))
                    levelChanged -> link.command("session.setThinking", p, sid, obj("level" to next.thinkingLevel))
                    else -> link.command("session.setPermission", p, sid, obj("mode" to next.permission.wire))
                } as JSONObject
                currentCoroutineContext().ensureActive()
                if (client !== link || key != (p to sid) || fileAccessGeneration != generation) return@load
                val accepted = result.optBoolean("ok")
                val verified = when {
                    modelChanged -> acknowledgedModel(next, modelCatalog, accepted, result.textOrNull("model"), result.textOrNull("provider"))
                    levelChanged -> accepted && (!result.has("level") || result.textOrNull("level") == next.thinkingLevel)
                    else -> accepted && (!result.has("permissionMode") || result.textOrNull("permissionMode") == next.permission.wire)
                }
                if (!verified) {
                    fail("电脑未确认本次更改，正在重新同步")
                } else {
                    if (modelChanged) {
                        sessionThinking = null
                        contextUsage = PhoneContext()
                    }
                    options = if (modelChanged) next.copy(thinkingLevel = null) else next
                    settingNotice = SettingNotice("已切换至 $detail")
                }
                scheduleRefresh()
            } catch (e: LinkError) {
                if (e.unavailable) accessLost(e.detail)
                fail(e.detail)
                if (modelChanged) refreshModelCatalog()
                if (!e.unavailable) scheduleRefresh()
            } catch (_: Exception) {
                currentCoroutineContext().ensureActive()
                fail("更改未确认，正在重新同步")
                scheduleRefresh()
            } finally {
                if (key == (p to sid) && client === link) savingSetting = false
            }
        }
    }
    override fun onCleared() {
        draftPersistence?.flush()
        notifications.close()
        client?.close()
    }
}
