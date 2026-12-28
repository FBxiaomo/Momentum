package com.momentum.mobile

import android.app.Application
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

data class PcItem(val id: String, val name: String, val open: Boolean = true)
data class PcLine(val user: Boolean, val text: String)
private fun JSONArray.rows() = (0 until length()).mapNotNull { optJSONObject(it) }
private fun Permission.wire() = when (this) {
    Permission.ReadOnly -> "readonly"
    Permission.Full -> "full"
    Permission.Standard -> "standard"
}

class DesktopState(app: Application) : AndroidViewModel(app) {
    private val vault = DesktopVault(app)
    private var connection: Job? = null
    private var client: DesktopLink? = null
    private var operation: Job? = null
    private var updates: Job? = null
    private var device: JSONObject? = runCatching { vault.load() }.getOrNull()
    var paired by mutableStateOf(device != null)
    var online by mutableStateOf(false)
    var status by mutableStateOf("连接电脑")
    var name by mutableStateOf(device?.optString("pcName") ?: "")
    var error by mutableStateOf<String?>(null)
    var code by mutableStateOf("")
    var connecting by mutableStateOf(false)
    var projects by mutableStateOf(emptyList<PcItem>())
    var project by mutableStateOf<PcItem?>(null)
    var sessions by mutableStateOf(emptyList<PcItem>())
    var session by mutableStateOf<PcItem?>(null)
    var lines by mutableStateOf(emptyList<PcLine>())
    var options by mutableStateOf(ChatOptions())
    var models by mutableStateOf(emptyList<String>())
    var busy by mutableStateOf(false)
    private val drafts = mutableStateMapOf<Pair<String?,String?>,String>()
    private val key get() = project?.id to session?.id
    var draft: String
        get() = drafts[key].orEmpty()
        set(text) { drafts[key] = text }
    init { if (paired) connect() }

    fun stop(forget: Boolean = false) {
        updates?.cancel()
        operation?.cancel()
        busy = false
        connection?.cancel()
        client?.close()
        client = null
        online = false
        connecting = false
        code = ""
        if (forget) {
            leave()
            vault.clear()
            device = null
            projects = emptyList()
            drafts.clear()
            paired = false
            name = ""
        }
        status = if (paired) "已断开 · $name" else "连接电脑"
    }

    fun connect(uri: String? = null) {
        stop()
        connecting = true
        status = "正在连接电脑…"
        connection = viewModelScope.launch {
            try {
                if (uri != null) {
                    val pairing = DesktopLink()
                    val saved = try { pairing.pair(uri) { code = it; status = "等待电脑确认" } }
                        finally { pairing.close() }
                    vault.save(saved)
                    device = saved
                    paired = true
                    name = saved.getString("pcName")
                    code = ""
                }
                val link = DesktopLink()
                client = link
                link.listen(requireNotNull(device), {
                    connecting = false
                    online = true
                    status = "已连接 · $name"
                    load {
                        projects = (link.command("project.list") as JSONArray).rows().map {
                            PcItem(it.getString("id"), it.getString("name"), it.optBoolean("open", true))
                        }
                    }
                }, { scheduleRefresh() })
            } catch (e: Exception) {
                if (!isActive) return@launch
                if (e is Revoked) {
                    stop(true)
                    error = "配对已失效，请重新扫码"
                } else {
                    stop()
                    error = (e as? LinkError)?.detail ?: "连接失败，请检查网络、电脑端 App 通道和配对二维码"
                }
            }
        }
    }

    private fun load(block: suspend (DesktopLink) -> Unit) {
        val link = client
        if (!online || link == null) { error = "电脑已离线，请重新连接"; return }
        operation?.cancel()
        operation = viewModelScope.launch {
            busy = true
            try { block(link) }
            catch (e: Exception) {
                if (isActive) error = (e as? LinkError)?.detail ?: "操作未确认，请刷新会话后检查结果"
            } finally { if (isActive) busy = false }
        }
    }
    fun leave() {
        operation?.cancel()
        updates?.cancel()
        busy = false
        project = null
        session = null
        lines = emptyList()
        sessions = emptyList()
    }
    fun back() {
        val p = project
        if (session != null && p != null && online) select(p, "") {} else leave()
    }
    fun select(target: PcItem, text: String, transferred: () -> Unit) {
        if (!online) { error = "电脑已离线，请重新连接"; return }
        leave()
        project = target
        load { link ->
            if (!target.open) link.command("project.open", target.id)
            project = target.copy(open = true)
            sessions = (link.command("session.list", target.id) as JSONArray).rows().map {
                PcItem(it.getString("sessionId"), it.optString("title").ifBlank { "未命名会话" })
            }
            if (text.isNotBlank()) {
                enter(link, PcItem("", "新会话"))
                draft = listOf(draft, text).filter { it.isNotBlank() }.joinToString("\n")
                transferred()
            }
        }
    }
    fun open(item: PcItem) = load { enter(it, item) }
    private suspend fun enter(link: DesktopLink, item: PcItem) {
        val p = requireNotNull(project).id
        val cap = link.command("capability.models") as JSONObject
        val provider = cap.optJSONArray("providers")?.optJSONObject(0)
        models = provider?.optJSONArray("models")?.rows()?.map { it.getString("id") }.orEmpty()
        val data = if (item.id.isEmpty()) link.command("session.create", p) as JSONObject
            else link.command("session.snapshot", p, item.id) as JSONObject
        val cache = data.optJSONObject("cache") ?: data
        val model = cache.optString("model").ifEmpty { provider?.optString("currentModel").orEmpty() }
        options = ChatOptions(model.ifEmpty { "默认模型" },
            Permission.entries.find { it.wire() == cache.optString("permissionMode") } ?: Permission.Standard)
        lines = emptyList()
        session = item
        applySnapshot(data)
    }
    private fun applySnapshot(data: JSONObject) {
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
    private var dirty = false
    private fun scheduleRefresh() {
        if (session == null) return
        dirty = true
        if (updates?.isActive == true) return
        updates = viewModelScope.launch {
          while (dirty) {
            delay(800)
            operation?.join()
            dirty = false
            val p = project?.id ?: return@launch
            val sid = session?.id?.takeIf { it.isNotBlank() } ?: return@launch
            try {
                val data = client?.command("session.snapshot", p, sid) as? JSONObject ?: return@launch
                if (key == (p to sid)) applySnapshot(data)
            } catch (_: Exception) { if (isActive && online) error = "同步失败，请重新打开会话" }
          }
        }
    }
    fun send() {
        if (busy || draft.isBlank()) return
        val text = draft
        val previous = key
        load { link ->
            val p = requireNotNull(project).id
            val sid = session?.id?.takeIf { it.isNotBlank() }
            val response = link.command("session.send", p, sid, obj("text" to text,
                "permissionMode" to options.permission.wire(), "model" to options.model.takeUnless { it == "默认模型" })) as JSONObject
            val newId = response.getString("sessionId")
            val extra = draft.takeUnless { it == text }.orEmpty()
            drafts.remove(previous)
            if (sid == null) session = PcItem(newId, text.take(32))
            draft = extra
            lines = lines + PcLine(true, text)
            scheduleRefresh()
        }
    }
    fun configure(next: ChatOptions) {
        if (busy || next == options) return
        val sid = session?.id.orEmpty()
        if (sid.isEmpty()) { options = next; return }
        load { link ->
            if (next.model != options.model)
                link.command("session.setModel", project?.id, sid, obj("model" to next.model))
            else link.command("session.setPermission", project?.id, sid, obj("mode" to next.permission.wire()))
            options = next
        }
    }
    override fun onCleared() { client?.close() }
}
