package com.momentum.mobile

import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.os.Bundle
import java.io.File
import java.security.KeyStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.delay

/**
 * The workflow adds this and the exact development DraftStore to a disposable
 * debug-only source set after the native build. This runs in a different UID
 * from both installed clients, with synthetic device IDs and no pairing.
 */
class DraftChecks : Instrumentation() {
    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        start()
    }

    override fun onStart() {
        val report = Bundle()
        var stage = "fixture"
        try {
            val app = targetContext.applicationContext as Application
            check(app.packageName == "com.momentum.mobile.debug")
            val file = File(app.noBackupFilesDir, "drafts.enc")
            check(!file.exists())
            val first = "paired-computer-one"
            val second = "paired-computer-two"
            val sample = "draft-check-\u7532\u4e59\n   C++ / café / 片段  \uD83C\uDF0A"
            val a = SavedDraft(WorkRef("test-project", "test-session"), sample, true)
            val b = SavedDraft(WorkRef("test-project", ""), "new-chat", false, "TestModel", "provider", "high", true)
            val alerts = mutableListOf<String>()
            fun store() = DraftStore(app) { alerts.add(it) }
            fun hasKey(): Boolean = KeyStore.getInstance("AndroidKeyStore")
                .apply { load(null) }.containsAlias("momentum-flutter-drafts-v1")
            runBlocking(Dispatchers.Main) {
                stage = "initial"
                val initial = store()
                check(initial.open(first).isEmpty())
                initial.replace(a)
                initial.replace(b)
                check(initial.checkpoint())
                stage = "encrypted"
                val before = withContext(Dispatchers.IO) {
                    check(hasKey())
                    file.readBytes()
                }
                val encoded = String(before, Charsets.ISO_8859_1)
                check(listOf("draft-check-", "new-chat", "test-project", "test-session", "TestModel", first).none { it in encoded })
                stage = "round-trip"
                val restored = store()
                check(restored.open(first) == listOf(a,b))
                check(store().open(second).isEmpty())
                check(alerts.size == 1)
                check(store().open(first) == listOf(a,b))
                stage = "coalesced"
                repeat(120) { restored.replace(a.copy(text = "edit $it")) }
                delay(1100)
                val edits = store().open(first)
                check(edits.size == 2 && edits.last().text == "edit 119")
                val after = withContext(Dispatchers.IO) { file.readBytes() }
                check(!before.copyOfRange(1,13).contentEquals(after.copyOfRange(1,13)))
                stage = "bounds"
                val bounded = store()
                bounded.open(first)
                repeat(25) { i -> bounded.replace(SavedDraft(WorkRef("many", "s$i"), "line$i", false)) }
                check(bounded.checkpoint())
                val twenty = store().open(first)
                check(twenty.size == 20 && twenty.first().ref.sessionId == "s5" && twenty.last().ref.sessionId == "s24")
                val large = "中文".repeat(47_000)
                repeat(4) { i -> bounded.replace(SavedDraft(WorkRef("bulk","long$i"), large, false)) }
                check(bounded.checkpoint())
                check(withContext(Dispatchers.IO) { file.length() } in 1..524_288L)
                val retained = store().open(first).filter { it.ref.projectId == "bulk" }
                check(retained.size == 1 && retained.single().text == large && retained.single().ref.sessionId == "long3")
                stage = "over-char-limit"
                val oversized = "x".repeat(100_005)
                bounded.replace(SavedDraft(WorkRef("bulk", "huge"), oversized, false))
                check(bounded.checkpoint())
                val afterHuge = store().open(first)
                check(afterHuge.none { it.ref.sessionId == "huge" })
                check(afterHuge.any { it.ref.projectId == "bulk" && it.ref.sessionId == "long3" && it.text == large })
                stage = "confirm-clears-pending"
                val pendingRef = WorkRef("bulk", "ack-test")
                bounded.replace(SavedDraft(pendingRef, "waiting-ack", true))
                check(bounded.checkpoint())
                val pendingRead = store().open(first).single { it.ref == pendingRef }
                check(pendingRead.unconfirmed && pendingRead.text == "waiting-ack")
                bounded.replace(SavedDraft(pendingRef, "", false))
                check(bounded.checkpoint())
                check(store().open(first).none { it.ref == pendingRef })
                stage = "prune"
                bounded.retainProjects(setOf("absent"))
                check(bounded.checkpoint())
                check(store().open(first).isEmpty())
                stage = "erase"
                bounded.replace(a)
                bounded.flush()
                bounded.replace(b)
                bounded.erase()
                check(store().open(second).isEmpty())
                delay(800)
                check(withContext(Dispatchers.IO) { !file.exists() && !hasKey() })
                stage = "erase-when-empty"
                val emptyStore = store()
                emptyStore.open(second)
                emptyStore.erase()
                check(store().open(second).isEmpty())
                delay(300)
                check(withContext(Dispatchers.IO) { !file.exists() && !hasKey() })
                stage = "damaged-file"
                val other = store()
                other.open(second)
                other.replace(b)
                check(other.checkpoint())
                withContext(Dispatchers.IO) { file.writeBytes(byteArrayOf(1, 2, 3)) }
                check(store().open(second).isEmpty())
                other.erase()
                check(store().open(first).isEmpty())
            }
            report.putString("result", "B4_STORAGE_OK")
            finish(Activity.RESULT_OK, report)
        } catch (e: Exception) {
            report.putString("result", "B4_STORAGE_FAILED:$stage:" + e.javaClass.simpleName)
            finish(Activity.RESULT_CANCELED, report)
        }
    }
}
