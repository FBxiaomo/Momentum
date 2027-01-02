package com.momentum.mobile

import android.app.Application
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Only the Flutter entry installs this store. State is owned by the main thread.
 * An application-wide serial queue orders an old Activity's last write before
 * a new one reads. No coroutine cancellation can leave a half-written file.
 */
internal class DraftStore(app: Application, private val warn: (String) -> Unit) : DraftPersistence {
    private companion object {
        val io = Executors.newSingleThreadExecutor { job -> Thread(job, "draft-storage") }
        const val ALIAS = "momentum-flutter-drafts-v1"
        const val LIMIT = 512 * 1024
        const val MAX_TEXT_CHARS = 100_000
        const val COUNT = 20
        const val IV_BYTES = 12
        const val OVERHEAD = 1 + IV_BYTES + 16
        const val VERSION: Byte = 1
    }

    private val file = AtomicFile(File(app.noBackupFilesDir, "drafts.enc"))
    private val handler = Handler(Looper.getMainLooper())
    private val saveLater = Runnable { flush() }
    private val recent = linkedMapOf<WorkRef, SavedDraft>()
    private var owner: String? = null
    private var dirty = false
    private var revision = 0L
    private var previous: Deferred<Boolean>? = null
    private var warned = false

    private fun <T> submit(block: () -> T): Deferred<T> {
        val result = CompletableDeferred<T>()
        io.execute {
            try { result.complete(block()) }
            catch (e: Exception) { result.completeExceptionally(e) }
        }
        return result
    }

    private fun keystore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private fun getKey(create: Boolean): SecretKey {
        val store = keystore()
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        check(create)
        val spec = KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply { init(spec) }.generateKey()
    }

    private fun Cipher.bind(deviceId: String) {
        updateAAD("Momentum/Flutter/drafts/v1\u0000$deviceId".toByteArray(Charsets.UTF_8))
    }

    private fun read(deviceId: String): List<SavedDraft> {
        val data = try {
            file.openRead().use { stream ->
                require(stream.channel.size() in OVERHEAD.toLong()..LIMIT.toLong())
                stream.readBytes()
            }
        } catch (_: java.io.FileNotFoundException) { return emptyList() }
        require(data[0] == VERSION)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getKey(false), GCMParameterSpec(128, data, 1, IV_BYTES))
        cipher.bind(deviceId)
        val raw = cipher.doFinal(data, 1 + IV_BYTES, data.size - 1 - IV_BYTES)
        val array = try { JSONArray(String(raw, Charsets.UTF_8)) } finally { raw.fill(0) }
        require(array.length() <= COUNT)
        return List(array.length()) { i ->
            val item = array.getJSONObject(i)
            val ref = WorkRef(item.getString("p"), item.getString("s"))
            val text = item.getString("t")
            require(ref.projectId.isNotBlank() && text.length <= MAX_TEXT_CHARS)
            fun optional(k: String) = (item.opt(k) as? String)?.takeIf { it.isNotBlank() && ref.sessionId.isEmpty() }
            SavedDraft(ref, text, item.optBoolean("pending"), optional("model"),
                optional("provider"), optional("level"), item.optBoolean("readonly"))
        }
    }

    private fun write(deviceId: String, rows: List<SavedDraft>): Boolean {
        if (rows.isEmpty()) {
            file.delete()
            check(!file.baseFile.exists())
            return false
        }
        // Count the bytes of the actual JSON, including separators and authenticated envelope.
        // Keep complete entries newest-first. Never truncate text or split surrogate pairs.
        val entries = ArrayList<String>()
        var bytes = OVERHEAD + 2
        var limited = false
        for (row in rows.asReversed()) {
            // 读取上限与写入保持一致，超长条目跳过而不截断，避免写盘后导致整库草稿无法读取。
            if (row.text.length > MAX_TEXT_CHARS) { limited = true; continue }
            val item = JSONObject().put("p", row.ref.projectId).put("s", row.ref.sessionId)
                .put("t", row.text).put("pending", row.unconfirmed)
            if (row.ref.sessionId.isEmpty() && row.model != null) {
                item.put("model", row.model).put("provider", row.provider)
                    .put("level", row.level).put("readonly", row.readOnly)
            }
            val encoded = item.toString()
            val size = encoded.toByteArray(Charsets.UTF_8).size + if (entries.isEmpty()) 0 else 1
            if (bytes + size > LIMIT) { limited = true; continue }
            entries.add(encoded)
            bytes += size
        }
        val clear = entries.asReversed().joinToString(",", "[", "]").toByteArray(Charsets.UTF_8)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val blob = try {
            cipher.init(Cipher.ENCRYPT_MODE, getKey(true))
            cipher.bind(deviceId)
            check(cipher.iv.size == IV_BYTES)
            byteArrayOf(VERSION) + cipher.iv + cipher.doFinal(clear)
        } finally { clear.fill(0) }
        check(blob.size in OVERHEAD..LIMIT)
        val stream = file.startWrite()
        try {
            stream.write(blob)
            file.finishWrite(stream)
        } catch (failure: Exception) {
            file.failWrite(stream)
            throw failure
        }
        check(file.readFully().contentEquals(blob))
        return limited
    }

    override suspend fun open(deviceId: String): List<SavedDraft> {
        require(deviceId.isNotBlank())
        val rev = ++revision
        owner = deviceId
        val loaded = submit { runCatching { read(deviceId) } }.await()
        if (owner != deviceId || revision != rev) return emptyList()
        if (loaded.isFailure) {
            warn("此设备的本地草稿暂时无法读取，请先检查配对和系统密钥")
            return emptyList()
        }
        val rows = loaded.getOrThrow()
        recent.clear()
        rows.forEach { recent[it.ref] = it }
        return rows
    }

    override fun replace(draft: SavedDraft) {
        if (owner == null) return
        val keep = draft.text.isNotBlank() || draft.model != null || draft.unconfirmed
        if (recent[draft.ref] == (if (keep) draft else null)) return
        recent.remove(draft.ref)
        if (keep) recent[draft.ref] = draft
        if (recent.size > COUNT) {
            recent.remove(recent.keys.first())
            if (!warned) warn("手机仅保留最近 20 份项目草稿，较早的草稿仅在本次打开期间可用")
            warned = true
        }
        revision++
        dirty = true
        handler.removeCallbacks(saveLater)
        if (!keep) flush() else handler.postDelayed(saveLater, 650)
    }

    override fun retainProjects(ids: Set<String>) {
        if (recent.keys.removeAll { it.projectId !in ids }) {
            revision++
            dirty = true
            flush()
        }
    }

    override fun flush() {
        handler.removeCallbacks(saveLater)
        val id = owner ?: return
        if (!dirty) return
        dirty = false
        val rev = revision
        val rows = recent.values.toList()
        previous = submit {
            val result = runCatching { write(id, rows) }
            handler.post {
                if (owner == id && rev == revision) {
                    if (result.isFailure) {
                        dirty = true
                        warn("草稿保存失败，当前文字仅保留在内存。请检查手机存储空间")
                    } else if (result.getOrNull() == true && !warned) {
                        warned = true
                        warn("本地草稿达到 512 KiB，部分文字仅在本次打开期间可用")
                    }
                }
            }
            result.isSuccess
        }
    }

    override suspend fun checkpoint(): Boolean {
        flush()
        return previous?.await() ?: true
    }

    override fun erase() {
        handler.removeCallbacks(saveLater)
        revision++
        owner = null
        dirty = false
        warned = false
        previous = null
        recent.clear()
        io.execute {
            val removed = runCatching { file.delete(); !file.baseFile.exists() }.getOrDefault(false)
            val destroyed = runCatching {
                val ks = keystore()
                if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS)
                !ks.containsAlias(ALIAS)
            }.getOrDefault(false)
            if (!removed || !destroyed) handler.post {
                if (owner == null) warn("无法完全清理本机草稿，请在系统设置中清除开发版应用数据")
            }
        }
    }
}
