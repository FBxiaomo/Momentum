package com.momentum.mobile

import androidx.compose.runtime.*
import java.util.UUID
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject

internal data class AssistantLine(val user: Boolean, val text: String, val turn: String)
internal data class GrantedDocs(val project: String, val name: String, val paths: List<String>, val until: Long)

// 旧电脑只返回剩余时间。只有明确声明配对范围的电脑才可省略本地计时器。
internal fun mlinExpiryMillis(scope: String?, remaining: Long): Long? = when (scope) {
    "pairing" -> null
    null -> remaining.coerceIn(0L, 15 * 60_000L)
    else -> 0L
}

/** 手机仅保存这条连接获准的消息；文档使用独立的只读授权。 */
@Stable
internal class PhoneAssistant(private val scope: CoroutineScope) {
    private var link: DesktopLink? = null
    private var query: Job? = null
    private var expiry: Job? = null
    private var read: Job? = null
    private var docExpiry: Job? = null
    private var visible = false
    private var foreground = false
    private var capable: Boolean? = null
    private var challenge: String? = null
    var deviceConsent by mutableStateOf<Boolean?>(null)
        private set
    var confirmationCode by mutableStateOf<String?>(null)
        private set
    private var pending: Pair<String, String>? = null
    var granted by mutableStateOf(false)
        private set
    var messages by mutableStateOf(emptyList<AssistantLine>())
        private set
    var draft by mutableStateOf("")
    var working by mutableStateOf(false)
        private set
    var reading by mutableStateOf(false)
        private set
    var grants by mutableStateOf<List<GrantedDocs>?>(null)
        private set
    var document by mutableStateOf<Pair<String, String>?>(null)
        private set
    var documentError by mutableStateOf<String?>(null)
        private set
    var notice by mutableStateOf<String?>(null)
        private set
    var uncertain by mutableStateOf(false)
        private set

    fun attach(next: DesktopLink?) {
        if (link === next) return
        query?.cancel()
        val lost = pending != null || (working && granted)
        clearAccess()
        clearDocs()
        capable = null
        challenge = null
        deviceConsent = null
        link = next
        if (lost) notice = "连接中断，操作结果尚未确认。请先查看电脑端，不会自动重发。"
        if (next != null) checkStatus()
    }
    fun forget() {
        attach(null)
        draft = ""
        notice = null
    }
    fun inForeground(value: Boolean) {
        if (value == foreground) return
        foreground = value
        if (!value) {
            clearDocs()
            messages = emptyList()
        } else checkStatus()
    }
    fun show(value: Boolean) {
        visible = value
        if (value) checkStatus() else clearDocs()
    }
    private fun clearAccess() {
        confirmationCode = null
        granted = false
        expiry?.cancel()
        working = false
        uncertain = false
        pending = null
        messages = emptyList()
    }
    fun clearDocs() {
        read?.cancel()
        docExpiry?.cancel()
        reading = false
        grants = null
        document = null
        documentError = null
    }
    private fun checkStatus() {
        if (visible && foreground && link != null && !working && capable != false) {
            command("status")
        }
    }
    fun authorize() = command(if (deviceConsent == null) "status" else "authorize")
    fun synchronize() = command("status")
    fun send() {
        val text = draft.trim()
        if (working || !granted || uncertain || text.isEmpty() || text.length > 12_000 || link == null) return
        pending = UUID.randomUUID().toString() to text
        command("send")
    }
    fun revoked() {
        query?.cancel()
        clearAccess()
        draft = ""
        notice = "电脑已撤销本机的 Mlin 对话授权。"
    }
    private suspend fun revoke(desktop: DesktopLink, token: String?) {
        val result = desktop.command("mlin.chat.close", data = token?.let { obj("challenge" to it) }) as JSONObject
        check(result.opt("authorized") == false)
    }
    suspend fun revokeBeforeRemoval(): Boolean {
        val desktop = link ?: return false
        query?.cancel()
        clearAccess()
        challenge?.let {
            revoke(desktop, it)
            return true
        }
        // 用户可能从未打开过 Mlin，先确认协议，避免向不支持 Mlin 的电脑发送未知命令。
        val catalog = desktop.command("capability.models") as JSONObject
        if (catalog.optJSONObject("features")?.optBoolean("mlinChat") != true) return false
        val status = desktop.command("mlin.chat.status", data = obj("scope" to "pairing")) as JSONObject
        if (status.optString("scope") != "pairing") return !status.has("scope")
        revoke(desktop, status.getString("challenge"))
        return true
    }
    fun close() {
        val desktop = link ?: return
        query?.cancel()
        clearAccess()
        draft = ""
        working = true
        notice = "尚未确认撤销，请在电脑端核对。"
        query = scope.launch {
            try {
                revoke(desktop, challenge)
                if (isActive && link === desktop) notice = "已撤销本机的 Mlin 对话授权。"
            }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                if (link === desktop) {
                    deviceConsent = null
                    notice = "撤销未确认，请刷新状态或在电脑「连接手机」中撤销。"
                }
            } finally {
                if (isActive && link === desktop) working = false
            }
        }
    }
    private fun command(action: String) {
        val desktop = link ?: return
        if (working) return
        working = true
        if (action != "status") notice = null
        query = scope.launch {
            try {
                // 旧电脑遇到不认识的命令会断开连接，先查询已有能力表。
                if (capable == null) {
                    val catalog = desktop.command("capability.models") as JSONObject
                    ensureActive()
                    capable = catalog.optJSONObject("features")?.optBoolean("mlinChat") == true
                }
                if (capable != true) {
                    notice = "请更新电脑端 Momentum 后使用 Mlin 对话。"
                    return@launch
                }
                var name = action
                while (isActive && link === desktop) {
                    val data = when (name) {
                        "status" -> obj("scope" to "pairing")
                        "send" -> pending?.let { obj("turn" to it.first, "text" to it.second, "challenge" to challenge) }
                        else -> challenge?.let { confirmationCode = it.take(6).uppercase(); obj("challenge" to it) }
                    }
                    val state = desktop.command("mlin.chat." + name, data = data) as JSONObject
                    ensureActive()
                    if (link !== desktop) return@launch
                    val accessScope = state.opt("scope") as? String
                    if (name == "status") {
                        check(accessScope == null || accessScope == "pairing")
                        challenge = if (accessScope == "pairing") UUID.fromString(state.getString("challenge")).toString() else null
                        deviceConsent = challenge != null
                    }
                    if (!state.optBoolean("authorized")) {
                        draft = ""
                        if (granted) notice = "授权已结束，请重新请求电脑确认。"
                        clearAccess()
                        return@launch
                    }
                    val remaining = mlinExpiryMillis(accessScope, state.optLong("remainingMs"))
                    if ((remaining == null) != (challenge != null) || remaining == 0L) {
                        clearAccess()
                        notice = "无法确认 Mlin 授权，请刷新状态。"
                        return@launch
                    }
                    granted = true
                    expiry?.cancel()
                    if (remaining != null) expiry = scope.launch {
                        delay(remaining)
                        query?.cancel()
                        clearAccess()
                        notice = "授权已到期，请重新请求电脑确认。"
                    }
                    val result = state.optJSONObject("latest")
                    val id = result?.optString("turn").orEmpty()
                    val sent = pending
                    if (sent != null && id == sent.first) {
                        if (foreground) messages = (messages + AssistantLine(true,sent.second,id)).takeLast(80)
                        if (draft.trim() == sent.second) draft = ""
                        pending = null
                        uncertain = false
                    } else if (sent != null) {
                        uncertain = true
                        notice = "发送尚未确认，请先到电脑端核对。"
                        return@launch
                    }
                    if (id.isBlank() || result == null) return@launch
                    when (result.optString("state")) {
                        "completed" -> {
                            if (foreground && messages.none { it.turn == id && !it.user })
                                messages = (messages + AssistantLine(false, result.optString("reply"), id)).takeLast(80)
                            notice = null
                            return@launch
                        }
                        "failed" -> { notice = "本轮未获得回复，请检查电脑端的模型或任务状态。"; return@launch }
                        "running" -> {
                            if (!visible || !foreground) return@launch
                            delay(1600)
                            if (!visible || !foreground) return@launch
                            name = "status"
                        }
                        else -> return@launch
                    }
                }
            } catch (e: Exception) {
                if (!isActive || link !== desktop) return@launch
                if (e is LinkError && e.code == "MLIN_ACCESS_REQUIRED") {
                    clearAccess()
                    notice = "电脑未授权或确认已超时。"
                } else {
                    uncertain = pending != null
                    notice = if (uncertain) "未收到发送回执，请刷新状态后核对。"
                        else (e as? LinkError)?.detail ?: "暂时无法连接 Mlin，请重试。"
                }
            } finally {
                if (isActive && link === desktop) {
                    confirmationCode = null
                    working = false
                }
            }
        }
    }
    fun documents(grant: GrantedDocs? = null, path: String? = null) {
        val desktop = link ?: return
        if (!foreground || !visible || reading) return
        clearDocs()
        reading = true
        read = scope.launch {
            try {
                if (grant == null || path == null) {
                    val list = desktop.command("mlin.documents.list") as JSONArray
                    ensureActive()
                    grants = (0 until list.length()).mapNotNull { i ->
                        val row = list.optJSONObject(i) ?: return@mapNotNull null
                        val paths = row.optJSONArray("paths") ?: return@mapNotNull null
                        val end = row.optLong("expiresAt")
                        if (end <= System.currentTimeMillis()) return@mapNotNull null
                        GrantedDocs(row.getString("projectId"), row.getString("projectName"),
                            (0 until paths.length()).map { paths.getString(it) }, end)
                    }
                    grants?.minOfOrNull { it.until }?.let(::expireDocs)
                } else {
                    if (path !in grant.paths || grant.until <= System.currentTimeMillis()) throw IllegalStateException()
                    val rows = desktop.command("mlin.documents.read", grant.project,
                        data = obj("paths" to JSONArray(listOf(path)))) as JSONArray
                    ensureActive()
                    val file = rows.getJSONObject(0)
                    if (file.getString("path") != path || grant.until <= System.currentTimeMillis()) throw IllegalStateException()
                    document = path to file.getString("text") + if (file.optBoolean("truncated")) "\n仅显示文档开头" else ""
                    expireDocs(grant.until)
                }
            } catch (_: Exception) {
                if (isActive && link === desktop) documentError = "无法读取，请到电脑端检查文档授权。"
            } finally { if (isActive) reading = false }
        }
    }
    private fun expireDocs(until: Long) {
        docExpiry = scope.launch {
            delay((until - System.currentTimeMillis()).coerceAtLeast(0L))
            clearDocs()
            documentError = "文档授权已到期。"
        }
    }
}
