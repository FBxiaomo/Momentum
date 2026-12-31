package com.momentum.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager

/** 输入法退场后 Android 仍可能保持文本焦点。只有本次编辑确实显示过软键盘，才据此收起输入框。 */
@Stable
internal class ComposerFocus(private val clearFocus: () -> Unit) {
    var focused by mutableStateOf(false)
        private set
    private var keyboardShown = false
    val modifier = Modifier.onFocusChanged { focusChanged(it.isFocused) }

    internal fun focusChanged(value: Boolean) {
        focused = value
        if (!value) keyboardShown = false
    }

    internal fun imeChanged(visible: Boolean, hold: Boolean) {
        if (!focused) return
        // 权限面板和模型浮窗会临时隐藏键盘。关闭浮窗时由原编辑器恢复输入。
        val dismiss = keyboardShown && !visible && !hold
        keyboardShown = visible
        if (dismiss) clear()
    }

    fun clear() {
        if (focused) clearFocus()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun rememberComposerFocus(hold: Boolean = false): ComposerFocus {
    val manager = LocalFocusManager.current
    val editor = remember(manager) { ComposerFocus { manager.clearFocus() } }
    val ime = WindowInsets.isImeVisible
    LaunchedEffect(editor, editor.focused, ime, hold) { editor.imeChanged(ime, hold) }
    // 接入实体键盘时没有 IME 的可见性变化，返回先结束编辑。
    BackHandler(enabled = editor.focused && !ime && !hold) { editor.clear() }
    return editor
}
