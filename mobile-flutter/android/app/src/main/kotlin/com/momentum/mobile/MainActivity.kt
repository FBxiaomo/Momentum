package com.momentum.mobile

import android.Manifest
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.lifecycleScope
import com.google.zxing.BinaryBitmap
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.conflate
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

// Flutter 是唯一渲染层。配对、通信、附件、问题确认与撤权均沿用同一套 Android 会话实现。
class MainActivity : FlutterFragmentActivity(), EventChannel.StreamHandler {
    private val pc by viewModels<DesktopState>()
    private var commands: MethodChannel? = null
    private var events: EventChannel? = null
    private var observers: Job? = null
    private var releaseSnapshots: (() -> Unit)? = null
    private var noticeTicket by mutableStateOf<String?>(null)
    private var draftRevision by mutableLongStateOf(0)
    private var assistantRevision by mutableLongStateOf(0)
    private var tab = 0
    private var drawer = false
    private var pickerOwner: Owner? = null
    private var picking = AttachmentKind.Doc
    private var readingFile by mutableStateOf(false)
    private var pairingEpoch: Int? = null
    private val pendingRows = mutableSetOf<Pair<String, String>>()

    private data class Owner(val access: Int, val view: Int, val project: String?, val session: String?)
    private data class DraftState(
        val access: Int,
        val view: Int,
        val project: String?,
        val id: String?,
        val text: String,
        val revision: Long,
    )
    private data class MlinDraftState(
        val access: Int,
        val granted: Boolean,
        val text: String,
        val revision: Long,
    )
    private fun owner() = Owner(pc.fileAccessGeneration,pc.chatViewGeneration,pc.project?.id,pc.session?.id)
    private fun Owner.matches(call: MethodCall, allowNewId: Boolean = false) =
        call.argument<Int>("access") == access && call.argument<Int>("view") == view &&
        call.argument<String>("project") == project && session != null &&
        (call.argument<String>("id") == session || (allowNewId && call.argument<String>("id") == ""))

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val state = pc
        state.installDraftPersistence(DraftStore(application) { state.error = it })
        pc.notifications.presentation = DevelopmentTaskCard
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        commands = MethodChannel(messenger,"com.momentum/phone.actions").also { it.setMethodCallHandler(::handle) }
        events = EventChannel(messenger,"com.momentum/phone.state").also { it.setStreamHandler(this) }
        // 首次全局写入只排队一次；没有挂载 Compose UI 时也能驱动共享状态的 snapshotFlow。
        val main = Handler(Looper.getMainLooper())
        val queued = AtomicBoolean(false)
        val flush = Runnable {
            queued.set(false)
            Snapshot.sendApplyNotifications()
        }
        val observer = Snapshot.registerGlobalWriteObserver {
            if (queued.compareAndSet(false,true)) main.post(flush)
        }
        releaseSnapshots = { observer.dispose(); main.removeCallbacks(flush) }
        Snapshot.sendApplyNotifications()
        takeTicket(intent)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        onCancel(null)
        commands?.setMethodCallHandler(null)
        events?.setStreamHandler(null)
        commands = null
        events = null
        releaseSnapshots?.invoke()
        releaseSnapshots = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
    override fun onStart() { super.onStart(); pc.setForeground(true) }
    override fun onStop() { pc.setForeground(false); super.onStop() }
    override fun onResume() {
        super.onResume()
        pc.assistant.inForeground(true)
        pc.notifications.checkAccess()
    }
    override fun onPause() { pc.assistant.inForeground(false); super.onPause() }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); takeTicket(intent) }
    private fun takeTicket(value: Intent?) {
        if (value?.action == TASK_OPEN) {
            noticeTicket = value.data?.lastPathSegment
            value.action = null
            value.data = null
        }
    }

    override fun onCancel(arguments: Any?) { observers?.cancel(); observers=null }
    override fun onListen(arguments: Any?, sink: EventChannel.EventSink) {
        onCancel(null)
        observers = lifecycleScope.launch {
            synchronizePage()
            launch {
                var last: PhoneFrame? = null
                snapshotFlow {
                    val includeDrafts = pc.session == null || pc.project == null
                    PhoneFrame(
                        pc.workspaceFields(includeDrafts) + ("picking" to readingFile),
                        pc.conversationFields(),
                        pc.assistant.fields(),
                        pc.modelCatalog,
                        pc.lines,
                    )
                }.conflate().collect { frame ->
                    val changed = frame.conversationChanged(last)
                    val mlinChanged = frame.mlinScopeChanged(last)
                    val delta = frame.changes(last)
                    last = frame
                    // 仅在首帧或会话/授权边界随主帧携带对应草稿，并用无观察读取 + 身份校验防错配。
                    val payload = if (!changed && !mlinChanged) {
                        delta
                    } else {
                        delta.toMutableMap().apply {
                            if (changed) {
                                val conv = frame.conversation
                                Snapshot.withoutReadObservation {
                                    if (conv == null) {
                                        if (pc.fileAccessGeneration == frame.home["access"] &&
                                            (pc.session == null || pc.project == null)) {
                                            put("draft", "")
                                            put("revision", draftRevision)
                                        }
                                    } else if (pc.fileAccessGeneration == frame.home["access"] &&
                                        pc.chatViewGeneration == conv["view"] &&
                                        pc.project?.id == conv["project"] &&
                                        pc.session?.id == conv["id"]) {
                                        put("draft", pc.draft)
                                        put("revision", draftRevision)
                                    }
                                }
                            }
                            if (mlinChanged) {
                                val granted = frame.assistant["granted"] == true
                                Snapshot.withoutReadObservation {
                                    if (pc.fileAccessGeneration == frame.home["access"] &&
                                        pc.assistant.granted == granted) {
                                        put("mlinDraft", if (granted) pc.assistant.draft else "")
                                        put("mlinRevision", assistantRevision)
                                    }
                                }
                            }
                        }
                    }
                    if (payload.isNotEmpty()) sink.success(payload)
                }
            }
            launch {
                snapshotFlow {
                    val projectId = pc.project?.id
                    val sessionId = pc.session?.id
                    DraftState(
                        access = pc.fileAccessGeneration,
                        view = pc.chatViewGeneration,
                        project = projectId,
                        id = sessionId,
                        text = if (projectId != null && sessionId != null) pc.draft else "",
                        revision = draftRevision,
                    )
                }.conflate().collect { state ->
                    if (state.id != null && state.project != null) {
                        sink.success(
                            mapOf(
                                "draftPacket" to mapOf(
                                    "access" to state.access,
                                    "view" to state.view,
                                    "project" to state.project,
                                    "id" to state.id,
                                    "text" to state.text,
                                    "revision" to state.revision,
                                ),
                            ),
                        )
                    }
                }
            }
            launch {
                snapshotFlow {
                    val granted = pc.assistant.granted
                    MlinDraftState(
                        access = pc.fileAccessGeneration,
                        granted = granted,
                        text = if (granted) pc.assistant.draft else "",
                        revision = assistantRevision,
                    )
                }.conflate().collect { state ->
                    if (state.granted) {
                        sink.success(
                            mapOf(
                                "mlinDraftPacket" to mapOf(
                                    "access" to state.access,
                                    "granted" to true,
                                    "text" to state.text,
                                    "revision" to state.revision,
                                ),
                            ),
                        )
                    }
                }
            }
            launch {
                snapshotFlow { pc.replyFields() }.conflate().collect { sink.success(mapOf("reply" to it)) }
            }
            launch {
                snapshotFlow { pc.expandedProjects.intersect(pc.projects.map { it.id }.toSet()) }.collect {
                    if(drawer) pc.setVisibleFolders(it)
                }
            }
            launch {
                snapshotFlow { if (pc.deviceReady && !pc.busy && pc.online) noticeTicket else null }.collect { ticket ->
                    if (ticket == null) return@collect
                    noticeTicket = null
                    val route = pc.notifications.resolve(ticket) ?: return@collect
                    val target = pc.projects.find { it.id==route.projectId } ?: return@collect
                    val row = pc.folderItems(target.id)?.find { it.id==route.sessionId } ?: PcItem(route.sessionId,"任务会话")
                    pc.openFromFolder(target,row) {
                        tab=0;drawer=false;synchronizePage()
                        sink.success(mapOf("openChat" to true))
                    }
                }
            }
        }
    }
    private fun synchronizePage() {
        pc.setHomeVisible(tab==0 && !drawer && pc.session==null)
        pc.setDrawerVisible(drawer)
        if (drawer) pc.setVisibleFolders(pc.expandedProjects)
        pc.assistant.show(tab==1)
    }
    private fun readProject(call: MethodCall): PcItem =
        pc.projects.firstOrNull { it.id == call.argument<String>("project") } ?: throw Changed()
    private fun findRow(project: PcItem,call: MethodCall): PcItem {
        val sid=call.argument<String>("id") ?: throw Changed()
        if (sid.isEmpty()) return PcItem("","新会话")
        return pc.folderItems(project.id)?.firstOrNull { it.id==sid }
            ?: pc.draftTargets().find { it.first.id==project.id && it.second.id==sid }?.second
            ?: throw Changed()
    }
    private class Changed : Exception()
    private fun handle(call: MethodCall, result: MethodChannel.Result) {
        lifecycleScope.launch {
            try {
                val value = invoke(call)
                result.success(if (value is Unit) null else value)
            } catch (_: Changed) {
                result.error("CHANGED","页面或连接已变化，请重试",null)
            } catch (cancel: CancellationException) {
                result.error("CANCELLED","操作已取消",null)
                throw cancel
            } catch (_: Exception) {
                result.error("UNAVAILABLE","操作暂时不可用，请刷新后重试",null)
            }
        }
    }

    private suspend fun invoke(call: MethodCall): Any? {
        val op = call.method
        fun text(key: String) = call.argument<String>(key) ?: throw Changed()
        val mlin = pc.assistant
        when (op) {
            "appearance", "updateAppearance" -> {
                val prefs = getSharedPreferences("flutter_appearance", MODE_PRIVATE)
                if (op == "updateAppearance") {
                    val mode = text("mode")
                    if (mode !in setOf("system", "light", "dark")) throw Changed()
                    val reduced = call.argument<Boolean>("reduced") ?: throw Changed()
                    prefs.edit().putString("mode", mode).putBoolean("reduced", reduced).apply()
                }
                return mapOf("mode" to prefs.getString("mode", "system"),
                             "reduced" to prefs.getBoolean("reduced", false))
            }
            "visibility" -> {
                tab=(call.argument<Int>("tab") ?: 0).coerceIn(0,2)
                drawer=call.argument<Boolean>("drawer")==true
                synchronizePage()
                return Unit
            }
            "dismissError" -> { pc.error=null; return Unit }
            "dismissNotice" -> { pc.dismissSettingNotice(); return Unit }
            "scan","pickQr" -> {
                if (pc.pairingInProgress || pc.busy || pc.paired) throw Changed()
                pairingEpoch=pc.fileAccessGeneration
                if(op=="scan") scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                    .setPrompt("扫描电脑端「连接手机」里的 App 配对码").setBeepEnabled(false).setOrientationLocked(false))
                else qrPicker.launch(arrayOf("image/*"))
                return Unit
            }
            "pair" -> {
                if (pc.pairingInProgress || pc.busy || pc.paired) throw Changed()
                val host=text("host").trim()
                val port=call.argument<Int>("port") ?: throw Changed()
                val code=text("code").trim().uppercase()
                if (!host.matches(Regex("[0-9.]{7,15}")) || port !in 1..65535 ||
                    !code.matches(Regex("[A-Z2-9]{6}"))) throw Changed()
                pc.connect(Uri.Builder().scheme("momentum").authority("pair")
                    .appendQueryParameter("h",host).appendQueryParameter("p",port.toString())
                    .appendQueryParameter("c",code).build().toString())
                return Unit
            }
            "cancelPair" -> { pairingEpoch=null; if (pc.pairingInProgress) pc.stop(); return Unit }
            "connect" -> { if(pc.paired) pc.connect(); return Unit }
        }
        val initial=owner()
        if(call.argument<Int>("access")!=initial.access) throw Changed()
        when (op) {
            "disconnect" -> { if (pc.busy) throw Changed(); pc.stop();return Unit }
            "forget" -> { if (pc.busy) throw Changed(); pc.removePairing();return Unit }
            "notifications" -> {
                if (call.argument<Boolean>("enable")!=true) return pc.enableTaskNotifications(false)
                if (Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=
                    android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    if (pendingPermission != null) return Unit
                    val request = CompletableDeferred<Boolean>()
                    pendingPermission = request
                    try {
                        notifyPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        if (!request.await()) return false
                    } finally { pendingPermission = null }
                    if (initial.access != pc.fileAccessGeneration || !pc.paired) throw Changed()
                }
                return pc.enableTaskNotifications(true)
            }
            "notificationSettings" -> {
                val fallback = Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", packageName, null))
                val target = if (Build.VERSION.SDK_INT >= 26)
                    Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName) else fallback
                try { startActivity(target) }
                catch (_: android.content.ActivityNotFoundException) { startActivity(fallback) }
                return Unit
            }
            "refresh" -> { pc.retryHome();return Unit }
            "toggle" -> { pc.toggleFolder(readProject(call));return Unit }
            "retryFolder" -> { pc.retryFolder(readProject(call));return Unit }
            "open" -> {
                val target=readProject(call)
                val row=findRow(target,call)
                if (!pc.canNavigate || readingFile) throw Changed()
                pc.openFromFolder(target,row) { tab=0; drawer=false; synchronizePage() }
                return Unit
            }
            "rename","archive" -> {
                val target=readProject(call)
                val row=findRow(target,call)
                if (row.name!=text("previous") || !pendingRows.add(target.id to row.id)) throw Changed()
                try {
                    return pc.changeSessionTitleOrArchive(target,row,if(op=="rename")text("title") else null)
                } finally { pendingRows.remove(target.id to row.id) }
            }
            "archived" -> { pc.archives.show(readProject(call).id);return Unit }
            "dismissArchived" -> { pc.archives.close();return Unit }
            "restore" -> {
                val target=readProject(call)
                val item=pc.archives.titles.firstOrNull { it.id==text("id") } ?: throw Changed()
                pc.archives.restore(target.id,item) {
                    pc.afterRestore(target,item) { _,_ -> pc.retryFolder(target) }
                }
                return Unit
            }
            "mlinAllow" -> { if(tab!=1 || !pc.online)throw Changed(); mlin.authorize();return Unit }
            "mlinSync" -> { if(tab==1 && pc.online) mlin.synchronize();return Unit }
            "mlinRevoke" -> { if(tab!=1 || !pc.online) throw Changed(); mlin.close();return Unit }
            "mlinSend" -> {
                if (tab!=1 || !pc.online || !mlin.granted || mlin.working || mlin.uncertain) throw Changed()
                mlin.draft=text("text");mlin.send();return Unit
            }
            "mlinDraft" -> {
                if(tab!=1 || !pc.online || !mlin.granted) throw Changed()
                mlin.draft=text("text")
                assistantRevision=call.argument<Number>("revision")?.toLong() ?: assistantRevision
                return Unit
            }
        }
        if (!initial.matches(call,op=="draft")) throw Changed()
        when (op) {
            "back" -> { pc.leave();synchronizePage() }
            "draft" -> {
                if(pc.unavailable) throw Changed()
                val value=text("text")
                if(value.length>100000) throw Changed()
                pc.editDraft(value,call.argument<Int>("from"))
                draftRevision=call.argument<Number>("revision")?.toLong() ?: draftRevision
            }
            "sessionRetry" -> pc.retryAccess()
            "older" -> pc.loadEarlierMessages()
            "acknowledge" -> pc.acknowledgeUnconfirmed()
            "send" -> {
                if(!pc.online || pc.busy || pc.unavailable || pc.session?.running==true ||
                    pc.sendUnconfirmed || readingFile || pc.question!=null)throw Changed()
                if (text("text")!=pc.draft) throw Changed()
                pc.send()
            }
            "stop" -> {
                if(!pc.online || pc.busy || pc.session?.running!=true || pc.unavailable)throw Changed()
                pc.stopReply()
            }
            "model","effort","permission" -> {
                if (!pc.online || pc.busy || pc.unavailable || pc.session?.running==true) throw Changed()
                val previous=pc.options
                val next=when(op) {
                    "model" -> previous.copy(model=text("model"),providerId=text("provider"))
                    "effort" -> {
                        if (text("model")!=previous.model) throw Changed()
                        previous.copy(thinkingLevel=text("level"))
                    }
                    else -> {
                        val value=Permission.choices.find { it.wire==text("mode") } ?: throw Changed()
                        if (value==Permission.Full && call.argument<Boolean>("confirmed")!=true) throw Changed()
                        previous.copy(permission=value)
                    }
                }
                pc.configure(next)
            }
            "catalog" -> pc.refreshModelCatalog()
            "answer" -> {
                val ask=pc.question?.takeIf { it.request==text("request") } ?: throw Changed()
                val answers=call.argument<Map<String,List<String>>>("answers")
                if (answers!=null && ask.answers(answers)==null) throw Changed()
                pc.answer(ask,answers)
            }
            "pick" -> {
                if (readingFile || pc.busy || pc.unavailable) throw Changed()
                picking=if(text("kind")=="image") AttachmentKind.Image else AttachmentKind.Doc
                pickerOwner=initial
                filePicker.launch(if(picking==AttachmentKind.Image) IMAGE_MIME_TYPES else DOCUMENT_MIME_TYPES)
            }
            "removeFile" -> {
                if (pc.busy || readingFile) throw Changed()
                pc.setAttachments(pc.attachments.filterNot { it.id==text("file") })
            }
            "saveFile" -> {
                if (Build.VERSION.SDK_INT < 29 || readingFile) throw Changed()
                val info=pc.lines.asSequence().flatMap { it.files.asSequence() }.find { it.id==text("file") } ?: throw Changed()
                val link=pc.fileLink() ?: throw Changed()
                val temp=StagedSessionFile(applicationContext,info)
                readingFile=true
                try {
                    temp.transfer(link,initial.project ?: throw Changed(),initial.session ?: throw Changed(),info,null) { }
                    if (initial!=owner() || link!==pc.fileLink())throw Changed()
                    return saveSessionDownload(applicationContext,temp.file,info.mime)
                } finally { temp.discard();readingFile=false }
            }
            "stats" -> {
                if (!pc.sessionStatsAvailable || initial.session.isNullOrEmpty() || pc.unavailable) return null
                val link=pc.fileLink() ?: throw Changed()
                val model=pc.options.model
                val row=link.command("session.stats",initial.project,initial.session)
                if (initial!=owner() || link!==pc.fileLink() || model!=pc.options.model) throw Changed()
                return (row as? JSONObject)?.statsFields()
            }
            else -> throw Changed()
        }
        return Unit
    }

    private var pendingPermission: CompletableDeferred<Boolean>? = null
    private val notifyPermission=registerForActivityResult(ActivityResultContracts.RequestPermission()) { accepted ->
        pendingPermission?.complete(accepted)
    }
    private val filePicker=registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val scope=pickerOwner
        pickerOwner=null
        if(scope==null || owner()!=scope || uris.isEmpty() || pc.busy || pc.unavailable) return@registerForActivityResult
        val kind=picking
        val current=pc.attachments
        readingFile=true
        lifecycleScope.launch {
            try {
                val items=withContext(Dispatchers.IO) {
                    readPickedAttachments(current,uris) { uri,left ->
                        require(uri.scheme=="content")
                        readAttachment(applicationContext,uri,kind,left)
                    }
                }
                if(owner()==scope && !pc.unavailable){
                    val result=mergeAttachments(pc.attachments,items.items)
                    pc.setAttachments(result.next)
                    (items.notice ?: result.notice)?.let { pc.error=it }
                }
            } finally { readingFile=false }
        }
    }
    private fun acceptQr(link: String?) {
        val scope=pairingEpoch
        pairingEpoch=null
        if (scope!=pc.fileAccessGeneration || pc.paired || pc.pairingInProgress) return
        if(link==null || link.length>8192 || !link.startsWith("momentum://pair?")) {
            pc.error="请使用电脑端「连接手机」里的 App 配对二维码"
            return
        }
        pc.connect(link)
    }
    private val scanner=registerForActivityResult(ScanContract()) { value ->
        if(value.contents!=null) acceptQr(value.contents) else pairingEpoch=null
    }
    private val qrPicker=registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri==null) { pairingEpoch=null;return@registerForActivityResult }
        lifecycleScope.launch {
            val link=withContext(Dispatchers.IO) {
                try { decodeImage(uri) } catch (_: Exception) { null }
            }
            acceptQr(link)
        }
    }
    private fun decodeImage(uri: Uri): String? {
        require(uri.scheme=="content")
        val opt=BitmapFactory.Options().apply { inJustDecodeBounds=true }
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opt) }
        require(opt.outWidth>0 && opt.outHeight>0)
        opt.inJustDecodeBounds=false
        opt.inSampleSize=thumbnailSampleSize(opt.outWidth,opt.outHeight,1600)
        val image=contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it,null,opt) } ?: return null
        return try {
            val w=image.width;val h=image.height
            val pixels=IntArray(w*h)
            image.getPixels(pixels,0,w,0,0,w,h)
            val bits=BinaryBitmap(HybridBinarizer(RGBLuminanceSource(w,h,pixels)))
            QRCodeReader().decode(bits).text
        } finally {image.recycle()}
    }
}
