package com.momentum.mobile

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull
import java.net.SocketException
import java.net.SocketTimeoutException

// 仅唤醒正在等待的那一次重试。握手期间或上一个配对遗留的唤醒不能消耗下一轮退避。
internal class ReconnectGate {
    private val wake = Channel<Unit>(Channel.RENDEZVOUS)

    fun resumeNow() = wake.trySend(Unit).isSuccess

    suspend fun await(delayMs: Long, mayConnect: () -> Boolean) {
        if (delayMs > 0 && mayConnect()) withTimeoutOrNull(delayMs) { wake.receive() }
        while (!mayConnect()) wake.receive()
    }
}

// WebSocket 的控制帧只验证到中继这一段。空闲时再检查电脑回执。
// 在读循环中按序检查，积压的有效业务帧先处理，应用暂停也不会导致恢复时立刻断线。
internal class DesktopHeartbeat(now: Long) {
    private var dueAt = now + INTERVAL
    private var probes = 0
    var nonce: String? = null
        private set

    fun received(now: Long) {
        probes = 0
        nonce = null
        dueAt = now + INTERVAL
    }

    fun remaining(now: Long) = (dueAt - now).coerceAtLeast(0)

    fun checkIdle(now: Long, active: Boolean, freshNonce: () -> String): String? {
        if (now < dueAt) return null
        if (!active || now - dueAt >= INTERVAL) received(now)
        if (!active) return null
        if (probes >= 2) throw DesktopUnresponsive()
        probes++
        dueAt = now + INTERVAL
        // 允许第一次回复迟到。只接受此连接本轮发出的 nonce 和经桌面签名的应答。
        return nonce ?: freshNonce().also { nonce = it }
    }

    companion object { const val INTERVAL = 15_000L }
}

internal class DesktopUnresponsive : Exception()
internal class ConnectionReplaced : Exception()

// 只保留白名单分类，不能把 URL、路由、标识、电脑消息或系统异常原文写到日志。
internal fun linkFailureKind(error: Throwable): String = when (error) {
    is DesktopUnresponsive -> "desktop-timeout"
    is ConnectionReplaced -> "replaced"
    is Revoked -> "revoked"
    is ConnectionDisabled -> "disabled"
    is SocketTimeoutException -> "socket-timeout"
    is java.net.ConnectException -> "connect"
    is SocketException -> when {
        error.message.orEmpty().contains("reset", ignoreCase = true) -> "socket-reset"
        error.message.orEmpty().contains("abort", ignoreCase = true) -> "socket-aborted"
        error.message.orEmpty().contains("closed", ignoreCase = true) -> "socket-closed"
        else -> "socket-error"
    }
    is java.io.EOFException -> "end-of-stream"
    is LinkError -> "peer-close"
    is LinkInterrupted -> "write-failed"
    is kotlinx.coroutines.TimeoutCancellationException -> "handshake-timeout"
    else -> "other"
}
