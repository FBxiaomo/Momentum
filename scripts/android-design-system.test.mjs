import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
const base=new URL('../android/app/src/main/java/com/momentum/mobile/',import.meta.url)
const src=n=>fs.readFileSync(new URL(n+'.kt',base),'utf8')
const design=src('MomentumDesign')
function hexToLum(h){
  const values=h.match(/../g).map(x=>parseInt(x,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
  return values.reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0)
}
function tokens(t){
 return Object.fromEntries([...t.matchAll(/(\w+) = (?:Color\(0xFF([A-F0-9]{6})\)|Color\.(White))/g)]
  .map(x=>[x[1],hexToLum(x[2]||'FFFFFF')]))
}
test('theme text has at least 4.5:1 contrast in both modes',()=>{
 for(const theme of ['day','night']){
  const values=tokens(design.split('private val '+theme+' = ')[1].split('\n)')[0])
  for(const [fg,bg] of [['onPrimary','primary'],['onSecondary','secondary'],['onSurface','surface'],['onBackground','background'],['onSurfaceVariant','surfaceVariant'],['onPrimaryContainer','primaryContainer'],['onSecondaryContainer','secondaryContainer'],['primary','surface'],['primary','background']]){
   const a=values[fg], b=values[bg], ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05)
   assert.ok(ratio>=4.5,theme+' '+fg+'/'+bg+': '+ratio.toFixed(2))
  }
 }
})
test('checked-in Android motion file tracks desktop source',()=>{
 execFileSync(process.execPath,['scripts/sync-android-motion.mjs','--check'],{cwd:new URL('..',import.meta.url)})
})
test('common surfaces use shared motion rather than private tuning',()=>{
 for(const name of ['MainActivity','Home','ProjectDrawer']){
  assert.doesNotMatch(src(name),/\bspring\s*\(/)
  assert.match(src(name),/MomMotion\./)
 }
})
test('drawer search and project headings use the same layout during filtering',()=>{
 const drawer=src('ProjectDrawer')
 assert.match(drawer,/if \(search\) searchList else browseList/)
 assert.doesNotMatch(drawer,/\.animateItem\(/)
 assert.match(drawer,/closeSearch\(\)/)
 assert.match(drawer,/结束搜索/)
 assert.match(drawer,/清空搜索/)
 const row=drawer.split('private fun DrawerSessionRow(')[1].split('private fun DrawerItem(')[0]
 assert.doesNotMatch(row,/CircularProgressIndicator/)
 assert.match(row,/Text\(item.name[\s\S]*RunningDots\("任务执行中"/)
 assert.match(row,/size\(trailingSize\)/)
})
test('gesture tracking is unsmoothed during drag, click targets remain available',()=>{
 const drawer=src('ProjectDrawer'),shell=src('MainActivity')
 assert.match(drawer,/fun progress\(\) = \(drag \?: slide\.value\)/)
 assert.match(drawer,/graphicsLayer \{ translationX =/)
 assert.match(shell,/position = \{ finger \?:.*dockPagePosition\(pager.currentPage, pager.currentPageOffsetFraction\)/)
 assert.match(shell,/awaitLongPressOrCancellation/)
 assert.match(shell,/changedToUpIgnoreConsumed/)
 assert.match(shell,/finally \{ release\(commit\) \}/)
 assert.doesNotMatch(src('DockLens'),/layer\.record\s*\{/i)
 const lens=src('DockLens')
 assert.match(lens,/SDK_INT >= 33 && view.isHardwareAccelerated/)
 assert.match(lens,/createRuntimeShaderEffect/)
 assert.match(lens,/\.drawBehind\s*\{/)
 assert.doesNotMatch(lens,/drawContent\s*\(/)
 assert.match(shell,/dockMagnification\(item\.ordinal, position\(\)\)/)
 assert.match(shell,/enableChatSwipe = chatVisible && pageInteractive/)
 assert.match(shell,/pageHasEditor = !choosing && \(chatVisible \|\| tab == Tab\.Mlin\)/)
 assert.match(shell,/editingPage = pageHasEditor && WindowInsets\.isImeVisible/)
 assert.match(shell,/canSlide = pageInteractive && !editingPage/)
 assert.match(shell,/if \(pageHasEditor\) Modifier\.imePadding\(\)/)
 assert.match(drawer,/if \(open && search\) Modifier\.imePadding\(\)/)
 assert.match(drawer,/if \(shouldOpen\)[\s\S]*keyboard\?\.hide\(\)[\s\S]*latestOpen\(\)/)
 assert.match(src('ChatScreen'),/fillMaxSize\(\)\.then\(modifier\)/)
 assert.match(shell,/DesktopPage\(desktop, openDrawer, goHome, drawerGesture\)/)
 assert.match(shell,/MainTabs\(pager, canSlide && !viewingDocuments/)
 assert.match(shell,/desktop\.rememberDrawerProject\(\)\s*goHome\(\)\s*openDrawer\(\)/)
 assert.match(shell,/val openDrawer = \{ browse\(FolderView\.Projects\) \}/)
 assert.match(shell,/fun browse\(view: FolderView\) \{[^}]*folderView = view\s+choosing = true/)
 assert.match(src('MainTabs'),/HorizontalPager\(/)
 assert.match(src('MainTabs'),/pager\.settledPage == page/)
 assert.match(src('MainTabs'),/CollectionInfo\(1, Tab\.entries\.size\)/)
 assert.match(src('MainTabs'),/clearAndSetSemantics/)
 assert.match(src('AssistantPage'),/if \(visible\) state\.show\(true\)/)
 assert.doesNotMatch(drawer,/then\(openSwipe\)/)
 assert.match(shell,/selectableGroup\(\)/); assert.match(shell,/role = Role\.Tab/)
 assert.match(shell,/if \(!editingPage\) Navigation/)
})
test('tabs retain the open session and floating partner leaves reading in control',()=>{
 const shell=src('MainActivity'), assistant=src('AssistantPage')
 assert.match(shell,/Tab\.Projects -> when \{\s*desktop\.session != null -> DesktopPage/)
 assert.match(shell,/onProfile = \{ selectTab\(Tab\.Profile/)
 assert.doesNotMatch(shell,/desktop\.leave\(\)\s*if \(name == "Mlin"\)/)
 assert.match(assistant,/rememberConversationFollow\(list\)/)
 assert.match(assistant,/align\(Alignment\.TopCenter\)\.width\(62\.dp\)\.height\(50\.dp\)/)
 assert.doesNotMatch(assistant,/scrollToItem\(state\.messages\.lastIndex\)|OptionBar\(/)
 assert.match(src('ChatOptions'),/ThinkingEffortSlider\(levels/)
 assert.match(src('ThinkingEffortSlider'),/pointerInput\(levels, current, active, rtl\)/)
})
test('the idle composer reserves only its plus and send buttons, providers stay in the menu',()=>{
 const shell=src('ChatScreen')
 const toolbar=src('ChatOptions').split('fun OptionBar(')[1].split('private enum class ModelPage')[0]
 assert.match(shell,/if \(stacked\) controls\?\.invoke\(editorHeightPx\)/)
 assert.match(shell,/start = if \(stacked\) 12\.dp else 48\.dp,\s*end = if \(stacked\) 12\.dp else 48\.dp/)
 assert.doesNotMatch(toolbar,/providerLabel|pairLabel|供应商/)
 assert.match(toolbar,/directory\.label\(options\)/)
 assert.match(toolbar,/options\.displayEffort/)
 assert.doesNotMatch(src('ConversationChrome'),/providerLabel|pairLabel/)
 assert.match(src('ChatOptions'),/catalog\.pairLabel\(options\)/)
})
