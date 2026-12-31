package com.momentum.mobile

import androidx.annotation.DrawableRes
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource

/** Momentum's own icon family. Geometry is synchronized by android/qa/sync-icons.py. */
internal enum class MomentumGlyph(@DrawableRes val res: Int) {
    Chat(R.drawable.mom_chat), Grid(R.drawable.mom_grid), More(R.drawable.mom_more),
    Add(R.drawable.mom_add), Check(R.drawable.mom_check), Close(R.drawable.mom_close),
    Back(R.drawable.mom_back), Search(R.drawable.mom_search), Menu(R.drawable.mom_menu),
    Folder(R.drawable.mom_folder), FolderOpen(R.drawable.mom_folder_open),
    Desktop(R.drawable.mom_desktop), Devices(R.drawable.mom_devices), Home(R.drawable.mom_home),
    Profile(R.drawable.mom_profile), Scan(R.drawable.mom_scan), Activity(R.drawable.mom_activity),
    Send(R.drawable.mom_send), Latest(R.drawable.mom_latest), Compose(R.drawable.mom_compose), Chevron(R.drawable.mom_chevron)
}

@Composable
internal fun MomentumIcon(glyph: MomentumGlyph, contentDescription: String?, modifier: Modifier = Modifier,
                          tint: Color = LocalContentColor.current) =
    Icon(painterResource(glyph.res), contentDescription, modifier, tint)
