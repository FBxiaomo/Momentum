package com.momentum.mobile

import android.content.Context
import androidx.core.net.toUri
import androidx.core.content.edit
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.selects.onTimeout
import kotlinx.coroutines.selects.select
import android.os.SystemClock
import okio.utf8Size
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.*
import java.security.interfaces.ECPublicKey
import java.security.spec.*
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.*
import javax.crypto.spec.*
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import java.security.cert.CertificateFactory
import java.security.cert.CertificateException
import java.security.cert.X509Certificate

internal fun obj(vararg pairs: Pair<String, Any?>) = JSONObject().also { json ->
    pairs.forEach { (key, value) -> if (value != null) json.put(key, value) }
}
private fun ByteArray.b64() = Base64.encodeToString(this, Base64.NO_WRAP)
private fun String.bytes64() = Base64.decode(this, Base64.NO_WRAP)
private fun id() = UUID.randomUUID().toString()
private fun mac(key: ByteArray, data: ByteArray) = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(data)
}

internal class DesktopVault(context: Context) {
    private val prefs = context.getSharedPreferences("paired-desktop", Context.MODE_PRIVATE)
    private val alias = "momentum-pc-v1"
    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        return store.getKey(alias, null) as? SecretKey ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").build())
            generateKey()
        }
    }
    fun save(device: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val encoded = (cipher.iv + cipher.doFinal(device.toString().toByteArray())).b64()
        check(prefs.edit().putString("device", encoded).commit())
    }
    fun load(): JSONObject? {
        val data = prefs.getString("device", null)?.bytes64() ?: return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOf(12)))
        return JSONObject(String(cipher.doFinal(data.copyOfRange(12, data.size)), Charsets.UTF_8))
    }
    fun clear() { prefs.edit { clear() } }
}

private class Keys(secret: ByteArray) {
    // RFC 5869, one 32-byte SHA-256 block per desktop protocol label.
    private val prk = mac("momentum-remote-terminal-v1".toByteArray(), secret)
    private fun derive(label: String) = mac(prk, label.toByteArray() + byteArrayOf(1))
    private val auth = derive("authentication")
    private val tx = SecretKeySpec(derive("client-to-server"), "AES")
    private val rx = SecretKeySpec(derive("server-to-client"), "AES")
    fun proof(text: String) = mac(auth, text.toByteArray())
    fun verify(message: JSONObject, text: String) {
        require(MessageDigest.isEqual(proof(text), message.getString("proof").bytes64()))
    }
    fun seal(cid: String, seq: Long, envelope: JSONObject): JSONObject {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, tx)
        cipher.updateAAD("1:c2s:$cid:$seq".toByteArray())
        val data = cipher.doFinal(envelope.toString().toByteArray())
        return obj("type" to "mobile-encrypted", "sequence" to seq, "iv" to cipher.iv.b64(),
            "data" to data.copyOf(data.size - 16).b64(), "tag" to data.copyOfRange(data.size - 16, data.size).b64())
    }
    fun open(cid: String, seq: Long, frame: JSONObject): JSONObject {
        require(frame.getString("type") == "mobile-encrypted" && frame.getLong("sequence") == seq)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, rx, GCMParameterSpec(128, frame.getString("iv").bytes64()))
        cipher.updateAAD("1:s2c:$cid:$seq".toByteArray())
        val plain = cipher.doFinal(frame.getString("data").bytes64() + frame.getString("tag").bytes64())
        return JSONObject(String(plain, Charsets.UTF_8)).also {
            require(it.getString("connectionId") == cid && it.getLong("sequence") == seq && it.getInt("version") == 1)
        }
    }
}

internal class LinkError(message: String, val code: String? = null) : Exception(message) {
    val detail = when (code) {
        "PROJECT_NOT_OPEN" -> "请更新电脑端 Momentum，即可在手机访问未打开的项目"
        "PROJECT_NOT_FOUND" -> "项目已移除或目录暂不可用"
        "SESSION_NOT_FOUND" -> "此会话已无法访问，请重新选择会话"
        "SESSION_ARCHIVED" -> "此会话已归档，请在项目中恢复"
        else -> message
    }
    val unavailable get() = code in setOf("PROJECT_NOT_FOUND", "SESSION_NOT_FOUND", "SESSION_ARCHIVED", "PROJECT_NOT_OPEN")
}
// 命令超时不等于调用方协程被取消。保留外层轮询，并让发送端按未确认处理。
internal suspend fun <T : Any> awaitDesktopResult(reply: Deferred<T>, timeout: Long = 60_000): T =
    withTimeoutOrNull(timeout) { reply.await() } ?: throw java.net.SocketTimeoutException("等待电脑响应超时")

internal class Revoked : Exception()
internal class ConnectionDisabled : Exception()
internal fun fitsSocketQueue(bytes: Long, queued: Long) =
    bytes in 0L..(16L * 1024 * 1024) && queued in 0L..(16L * 1024 * 1024 - bytes)
internal class LinkInterrupted : Exception()

// The QR pins the exact leaf DER. Only after matching it can the peer certificate
// become the local trust anchor. OkHttp still verifies the IP against the SAN.
internal class RelayTrust(private val pin: ByteArray) : X509TrustManager {
    init { require(pin.size == 32) }
    override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
    override fun checkClientTrusted(chain: Array<out X509Certificate>, authType: String) {
        throw CertificateException("Client certificates are not supported")
    }
    override fun checkServerTrusted(chain: Array<out X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException("Missing relay certificate")
        if (!MessageDigest.isEqual(pin, MessageDigest.getInstance("SHA-256").digest(leaf.encoded))) {
            throw CertificateException("Relay certificate mismatch")
        }
        leaf.checkValidity()
        relayTrustAnchor(leaf).checkServerTrusted(chain, authType)
    }
}

private fun relayTrustAnchor(certificate: X509Certificate): X509TrustManager {
    val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
        load(null, null)
        setCertificateEntry("momentum", certificate)
    }
    return TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        .apply { init(store) }.trustManagers.filterIsInstance<X509TrustManager>().single()
}

internal class DesktopLink {
    companion object {
        private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .proxy(java.net.Proxy.NO_PROXY).pingInterval(15, TimeUnit.SECONDS).connectTimeout(7, TimeUnit.SECONDS).build()
    }
    private val frames = Channel<String>(64)
    private var ws: WebSocket? = null
    private lateinit var keys: Keys
    private val cid = id()
    private val outgoing = Mutex()
    private val replies = ReplyBuffer()
    private var sent = 0L
    private var received = 0L
    var chunkUploadSupported = false
        private set
    private val pending = mutableMapOf<String, CompletableDeferred<Any>>()
    fun close() {
        ws?.cancel()
        frames.cancel()
        pending.values.toList().forEach { it.completeExceptionally(LinkInterrupted()) }
        pending.clear()
    }
    private suspend fun connect(host: String, port: Int, relay: JSONObject? = null) {
        val parts = host.split('.')
        require(parts.size == 4 && parts.all { it.toIntOrNull() in 0..255 && it.toInt().toString() == it })
        require(port in 1..65535)
        val request = Request.Builder()
        val client = if (relay == null) {
            require(host.startsWith("192.168.") || host.startsWith("10.") ||
                (parts[0] == "172" && parts[1].toInt() in 16..31))
            request.url("ws://$host:$port/")
            http
        } else {
            val route = relay.getString("r")
            require(route.matches(Regex("[A-Za-z0-9_-]{43}")))
            val builder = http.newBuilder()
            require(relay.has("pin") != relay.has("cert"))
            val trust = if (relay.has("pin")) {
                val pin = relay.getString("pin")
                require(pin.matches(Regex("[A-Za-z0-9_-]{43}")))
                RelayTrust(Base64.decode(pin, Base64.URL_SAFE))
            } else {
                // Previously paired devices and QR codes from older desktops.
                val der = Base64.decode(relay.getString("cert"), Base64.URL_SAFE)
                val certificate = CertificateFactory.getInstance("X.509")
                    .generateCertificate(der.inputStream()) as X509Certificate
                certificate.checkValidity()
                builder.certificatePinner(CertificatePinner.Builder().add(host, CertificatePinner.pin(certificate)).build())
                relayTrustAnchor(certificate)
            }
            val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
            request.url("wss://$host:$port/phone").header("Authorization", "Bearer $route")
            builder.sslSocketFactory(ssl.socketFactory, trust).build()
        }
        val ready = CompletableDeferred<Unit>()
        ws = client.newWebSocket(request.build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { ready.complete(Unit) }
            override fun onMessage(webSocket: WebSocket, text: String) {
                // OkHttp 的读取线程可以暂停。密文按序到达，队列短时拥堵不能丢帧或主动断链。
                // close() 取消队列时也会唤醒挂起的发送者。
                frames.trySendBlocking(text)
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                ready.completeExceptionally(t)
                frames.close(t)
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                frames.close(when {
                    code == 1008 && reason in listOf("device revoked", "unknown device", "authentication failed") -> Revoked()
                    code == 1008 && reason == "channel disabled" -> ConnectionDisabled()
                    code == 1000 && reason == "replaced by new connection" -> ConnectionReplaced()
                    else -> LinkError("电脑已断开连接")
                })
                webSocket.close(1000, null)
            }
        })
        withTimeout(10000) { ready.await() }
    }
    private fun write(frame: JSONObject) = writeString(frame.toString())
    private fun writeString(frame: String, size: Long = frame.utf8Size()) {
        val socket = ws
        if (socket != null && !fitsSocketQueue(size, socket.queueSize())) {
            throw LinkError("发送内容过大或队列繁忙，请稍后重试或分批发送附件", "QUEUE_LIMIT")
        }
        if (socket?.send(frame) != true) {
            frames.close(LinkInterrupted())
            ws?.cancel()
            throw LinkInterrupted()
        }
    }
    private suspend fun read() = JSONObject(frames.receive())
    suspend fun pair(link: String, show: (String) -> Unit): JSONObject {
        val uri = link.trim().toUri()
        if (uri.scheme != "momentum" || uri.host != "pair") throw LinkError("请使用电脑端的 App 配对二维码")
        val host = uri.getQueryParameter("h").orEmpty()
        val port = uri.getQueryParameter("p")?.toIntOrNull() ?: 0
        val code = uri.getQueryParameter("c").orEmpty().uppercase()
        require(code.matches(Regex("[A-Z2-9]{6}")))
        val route = uri.getQueryParameter("r")
        val pin = uri.getQueryParameter("pin")
        val cert = uri.getQueryParameter("cert")
        require(route != null || (pin == null && cert == null))
        val relay = route?.let { obj("r" to it, "pin" to pin, "cert" to cert) }
        connect(host, port, relay)
        write(obj("type" to "mobile-pair-lookup", "code" to code))
        val lookup = withTimeout(8000) { read() }
        if (lookup.optString("type") != "mobile-pair-offer") throw LinkError("配对码已过期或电脑未开启 App 访问")
        val offer = JSONArray(String(Base64.decode(lookup.getString("payload"), Base64.URL_SAFE), Charsets.UTF_8))
        require(offer.getInt(0) == 1 && offer.getLong(7) > System.currentTimeMillis() &&
            (relay != null || offer.getInt(5) == port))
        val token = offer.getString(1)
        val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val pub = pair.public as ECPublicKey
        val raw = offer.getString(6).bytes64()
        require(raw.size == 65 && raw[0].toInt() == 4)
        val point = ECPoint(BigInteger(1, raw.copyOfRange(1, 33)), BigInteger(1, raw.copyOfRange(33, 65)))
        val peer = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, pub.params))
        val secret = KeyAgreement.getInstance("ECDH").run { init(pair.private); doPhase(peer, true); generateSecret() }
        keys = Keys(secret)
        val device = id()
        val digits = (ByteBuffer.wrap(keys.proof("pair:$token")).int.toLong() and 0xffffffffL) % 1000000
        show(digits.toString().padStart(6, '0'))
        val name = "Momentum · " + android.os.Build.MODEL.take(64)
        write(obj("type" to "mobile-pair-init", "deviceId" to device, "deviceName" to name,
            "token" to token, "publicKey" to pub.encoded.takeLast(65).toByteArray().b64()))
        val ack = withTimeout(65000) { read() }
        if (ack.optString("type") != "mobile-pair-accepted") throw LinkError("电脑未同意此次配对")
        require(ack.getString("pcId") == offer.getString(2))
        keys.verify(ack, "pair-accepted:$token:$device")
        return obj("deviceId" to device, "deviceName" to name, "pcName" to offer.getString(3),
            "host" to host, "port" to port, "relay" to relay, "secret" to secret.b64())
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    suspend fun listen(credential: JSONObject, active: () -> Boolean, connected: () -> Unit,
                       changed: (String?, String?, JSONObject) -> Unit) {
        connect(credential.getString("host"), credential.getInt("port"), credential.optJSONObject("relay"))
        keys = Keys(credential.getString("secret").bytes64())
        val device = credential.getString("deviceId")
        val nonce = id()
        write(obj("type" to "mobile-hello", "deviceId" to device, "deviceName" to credential.getString("deviceName"),
            "capabilities" to JSONArray(listOf("stream-delta", "android-execution", "attachment-chunks", "desktop-heartbeat")),
            "connectionId" to cid, "nonce" to nonce, "proof" to keys.proof("hello:$device:$cid:$nonce").b64()))
        val ack = withTimeout(8000) { read() }
        require(ack.getString("type") == "mobile-hello-ack" && ack.getString("connectionId") == cid)
        keys.verify(ack, "hello-ack:$device:$cid:$nonce")
        val caps = ack.optJSONArray("capabilities")
        fun supports(name: String) = caps != null && (0 until caps.length()).any { caps.optString(it) == name }
        chunkUploadSupported = supports("attachment-chunks")
        val heartbeat = if (supports("desktop-heartbeat")) DesktopHeartbeat(SystemClock.elapsedRealtime()) else null
        connected()
        while (true) {
            // select 优先已就绪的帧。避免用超时取消 receive，防止并发到达的帧丢失导致序号跳变。
            val first = if (heartbeat == null) frames.receive() else frames.tryReceive().getOrNull() ?: select<String?> {
                frames.onReceive { it }
                onTimeout(heartbeat.remaining(SystemClock.elapsedRealtime())) { null }
            }
            if (first == null) {
                heartbeat?.checkIdle(SystemClock.elapsedRealtime(), active(), ::id)?.let { token ->
                    write(obj("type" to "mobile-ping", "connectionId" to cid, "nonce" to token))
                }
                continue
            }
            val batch = withContext(Dispatchers.Default) {
                var raw: String = first
                val decoded = ArrayList<JSONObject>(4)
                val begin = System.nanoTime()
                var consumed = 0
                while (true) {
                    val frame = JSONObject(raw)
                    if (frame.optString("type") == "mobile-pong") {
                        // 应答与业务帧不共用序号。旧应答或校验失败的应答都不更新存活时间。
                        val token = heartbeat?.nonce
                        if (token != null && frame.optString("connectionId") == cid && frame.optString("nonce") == token &&
                            runCatching { keys.verify(frame, "pong:$cid:$token") }.isSuccess) {
                            heartbeat.received(SystemClock.elapsedRealtime())
                            if (BuildConfig.QA_FIXTURES) android.util.Log.i("MomentumLink", "desktop reply verified")
                        }
                    } else {
                        val envelope = keys.open(cid, ++received, frame)
                        heartbeat?.received(SystemClock.elapsedRealtime())
                        replies.decode(envelope)
                        decoded.add(envelope)
                    }
                    // 增量按原序合并。只消化已经到达的短帧，不等待后续包，限制单批占用。
                    if (++consumed >= 16 || raw.length > 96_000 || System.nanoTime() - begin >= 4_000_000L) break
                    raw = frames.tryReceive().getOrNull() ?: break
                }
                decoded
            }
            for (envelope in batch) {
                if (envelope.optString("kind") == "event") {
                    changed((envelope.opt("projectId") as? String)?.takeIf { it.isNotBlank() },
                        (envelope.opt("sessionId") as? String)?.takeIf { it.isNotBlank() },
                        envelope.getJSONObject("payload"))
                    continue
                }
                val result = pending.remove(envelope.optString("requestId")) ?: continue
                val payload = envelope.getJSONObject("payload")
                if (payload.optBoolean("ok")) result.complete(payload.opt("data") ?: JSONObject.NULL)
                else {
                    val error = payload.optJSONObject("error")
                    result.completeExceptionally(LinkError(error?.optString("message") ?: "电脑未能完成操作", error?.optString("code")))
                }
            }
        }
    }
    suspend fun command(name: String, project: String? = null, session: String? = null, data: JSONObject? = null,
                        onQueued: (() -> Unit)? = null): Any {
        val request = id()
        val reply = CompletableDeferred<Any>()
        pending[request] = reply
        try {
            // 编码大附件不能堵住主线程。保持线序，只有成功入队的帧才占用序号。
            outgoing.withLock {
                val seq = sent + 1
                val (frame, size) = withContext(Dispatchers.Default) {
                    val encoded = keys.seal(cid, seq, obj("version" to 1, "connectionId" to cid, "sequence" to seq,
                        "sentAt" to System.currentTimeMillis(), "kind" to "command", "requestId" to request,
                        "projectId" to project, "sessionId" to session,
                        "payload" to obj("command" to name, "data" to data))).toString()
                    encoded to encoded.utf8Size()
                }
                currentCoroutineContext().ensureActive()
                writeString(frame, size)
                sent = seq
                onQueued?.invoke()
            }
            return awaitDesktopResult(reply)
        } finally { pending.remove(request) }
    }
}
