"""Offline visual checks for the Momentum debug app on a disposable emulator."""
from pathlib import Path
import os
import re
from experience_evidence import inspect_window, measure, record_synthetic, render_metrics
import shlex
import struct
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.momentum.mobile.debug"
OUT = Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)


def adb(*args):
    return subprocess.check_output(["adb", "-s", "emulator-5554", *map(str, args)], timeout=35)


def shell(*args):
    return adb("shell", *args).decode().strip()


def tree():
    return inspect_window(shell, adb)


def bounds(node):
    return list(map(int, re.findall(r"-?\d+", node.get("bounds"))))


def find(label, package=PACKAGE):
    for _ in range(6):
        root = tree()
        for node in root.iter("node"):
            if node.get("package") != package:
                continue
            if label in (node.get("text"), node.get("content-desc"), node.get("class")) or label in node.get("text", "").splitlines():
                return bounds(node)
    raise AssertionError(f"Missing {label}")


def has_label(label):
    return any(label in (n.get("text"), n.get("content-desc")) or label in n.get("text", "").splitlines()
               for n in tree().iter("node") if n.get("package") == PACKAGE)


def wait_label(label, present=True, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if has_label(label) == present:
            return
        time.sleep(.35)
    raise AssertionError(f"Expected {label!r} present={present}")


def has_system_label(label):
    return any(label in (n.get("text"), n.get("content-desc")) or label in n.get("text", "").splitlines()
               for n in tree().iter("node") if n.get("package") != PACKAGE)


def find_system(label, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        matches = [node for node in tree().iter("node") if node.get("package") != PACKAGE and
                   (label in (node.get("text"), node.get("content-desc")) or label in node.get("text", "").splitlines())]
        if matches:
            target = next((node for node in matches if node.get("clickable") == "true"), matches[0])
            return bounds(target)
        time.sleep(.35)
    raise AssertionError(f"Missing system label {label}")


def tap_system(label):
    x, y, right, bottom = find_system(label)
    shell("input", "tap", (x + right) // 2, (y + bottom) // 2)


def picker_action(root, labels):
    for node in root.iter("node"):
        if not node.get("package", "").endswith(".documentsui"):
            continue
        # DocumentsUI grid items include size and date in the accessible name.
        # Never tap the preview affordance or an arbitrary first list item.
        label = node.get("text") or node.get("content-desc") or ""
        if label.split(", ", 1)[0] not in labels:
            continue
        x, y, right, bottom = bounds(node)
        shell("input", "tap", (x + right) // 2, (y + bottom) // 2)
        return True
    return False


def pick_qa_image(name="qa-image.png"):
    """Pick the named image from Recents or Images > Pictures on a disposable emulator."""
    deadline = time.monotonic() + 50
    selected = opened_roots = opened_images = opened_pictures = False
    while time.monotonic() < deadline:
        root = tree()
        if any(n.get("package") == PACKAGE and n.get("content-desc") == "移除 " + name
               for n in root.iter("node")):
            return
        if selected:
            picker_action(root, {"Select", "Open", "Add", "Done", "OK", "SELECT", "OPEN"})
        elif picker_action(root, {name}):
            selected = True
        elif not opened_pictures and picker_action(root, {"Pictures"}):
            opened_pictures = True
        elif not opened_roots and picker_action(root, {"Show roots", "Open navigation drawer"}):
            opened_roots = True
        elif opened_roots and not opened_images and picker_action(root, {"Images"}):
            opened_images = True
        time.sleep(.5)
    raise AssertionError(f"DocumentsUI did not attach {name}")


def scroll_drawer_to(label, downward=True):
    # Swipes stay inside the native drawer; the main chat is not scrolled or navigated.
    for _ in range(14):
        if has_label(label):
            return
        if downward:
            shell("input", "swipe", 230, 1900, 230, 520, 420)
        else:
            shell("input", "swipe", 230, 550, 230, 1950, 420)
        time.sleep(.25)
    raise AssertionError(f"Cannot reach {label} by scrolling drawer")


def tap(label, package=PACKAGE):
    x, y, right, bottom = find(label, package)
    shell("input", "tap", (x + right) // 2, (y + bottom) // 2)


def editing_model_bounds():
    # 键盘从底部升起时，旧坐标可能已落在软键盘的句号键上。连续两次核对编辑区、按钮与焦点。
    last = None
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        nodes = [n for n in tree().iter("node") if n.get("package") == PACKAGE]
        field = next((n for n in nodes if n.get("class") == "android.widget.EditText"), None)
        model = next((bounds(n) for n in nodes if n.get("content-desc") == "选择模型"), None)
        if field is not None and field.get("focused") == "true" and model:
            current = (bounds(field), model)
            if current == last and model[3] < expected_size[1] - 180 and current[0][3] <= model[1] + 6:
                return model
            last = current
        else:
            last = None
        time.sleep(.15)
    raise AssertionError(("Model control did not settle above the keyboard", last))


def check_composer_model(model=None):
    if not has_label("选择模型"):
        focus_editor()
    editing_model_bounds()
    if model:
        find(model)
    root = tree()
    visible = " ".join(n.get(k, "") for n in root.iter("node") if n.get("package") == PACKAGE
                       for k in ("text", "content-desc"))
    assert not any(p in visible for p in ("联调供应商", "第二供应商", "qa-provider", "qa-second")), visible[:220]


def permission_button(label):
    if not has_label(label):
        focus_editor()
    find(label)


def choose_auto_permission(capture_name):
    permission_button("会话权限，标准")
    tap("会话权限，标准")
    find("完全")
    assert find("标准")[1] < find("自动")[1] < find("完全")[1]
    assert not has_label("只读")
    capture(capture_name)
    tap("自动")
    find("会话权限，自动")


def cancel_full_permission(tmp):
    tap("取消")
    # 确认框和权限面板是两层窗口。等前一层真正消失，再将返回键发给权限面板。
    wait_label("启用完全访问？", present=False, timeout=12)
    find("会话权限")
    find("当前为只读（旧配置）。切换后，无法从此菜单切回只读。")
    assert not (tmp / "qa-permissions").exists()
    shell("input", "keyevent", "BACK")
    wait_label("启用完全访问？", present=False)
    wait_label("添加附件")
    assert not (tmp / "qa-permissions").exists()


def focus_editor():
    tap("android.widget.EditText")
    # input text 会立即注入按键，先等编辑器确实获得输入焦点，再独立核对切换前后的文本。
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        if any(n.get("package") == PACKAGE and n.get("class") == "android.widget.EditText"
               and n.get("focused") == "true" for n in tree().iter("node")):
            return
    raise AssertionError("Composer did not acquire input focus")


def draft_text():
    fields = [n for n in tree().iter("node") if n.get("package") == PACKAGE
              and n.get("class") == "android.widget.EditText"]
    assert len(fields) == 1
    return fields[0].get("text", "")


def composer_layout(expanded, draft, *, mlin=False):
    # 依据编辑器、按钮的实际位置、焦点和可访问性节点核对收起与展开。
    deadline = time.monotonic() + 18
    while True:
        nodes = [n for n in tree().iter("node") if n.get("package") == PACKAGE]
        fields = [n for n in nodes if n.get("class") == "android.widget.EditText"]
        def rect(label):
            return next((bounds(n) for n in nodes if label in (n.get("content-desc"), n.get("text"))), None)
        send = rect("发送给 Mlin" if mlin else "发送")
        if len(fields) == 1 and send is not None and (fields[0].get("focused") == "true") == expanded:
            editor = bounds(fields[0])
            row = (editor[1] + editor[3]) // 2
            target = (send[1] + send[3]) // 2
            if expanded and target < expected_size[1] * .82 or not expanded and target > expected_size[1] * .8:
                break
        if time.monotonic() >= deadline:
            raise AssertionError(("Focus/IME mismatch", expanded, mlin, len(fields), send))
        time.sleep(.2)
    assert fields[0].get("text", "") == draft, ("Draft changed", repr(fields[0].get("text", "")), repr(draft))
    if not expanded:
        assert abs(row - target) < 18, ("Not on one row", editor, send)
        assert editor[2] <= send[0] + 2
    model = rect("选择模型")
    labels = [line.strip() for n in nodes for line in n.get("text", "").splitlines()]
    permissions = any((n.get("content-desc") or "").startswith("会话权限，") for n in nodes)
    if not expanded or mlin:
        assert not model and not permissions, ("Tools visible outside project editing", model, permissions)
        assert not any(text in ("QA", "同名模型 · QA", "Momentum Reasoning Long Model 2026", "思考强度",
                                "· 高", "· 中", "· 低") for text in labels), "Collapsed composer displayed model text"
    if not mlin:
        plus = rect("添加附件")
        assert plus and plus[0] < send[0], (plus, send)
        assert abs((plus[1] + plus[3])//2 - target) < 20
        assert not any("联调供应商" in text or "第二供应商" in text for text in labels)
        if expanded:
            assert model and plus[0] < model[0] < send[0], (plus, model, send)
            assert abs((model[1] + model[3])//2 - target) < 20
            assert editor[3] <= model[1] + 12, (editor, model)
            assert permissions
            if os.environ.get("QA_COMPOSER_ONLY") == "true":
                assert "· 中" in labels, "Thinking effort hidden"
                assert "Momentum Reasoning Long Model 2026" in labels, "Current model missing"
        else:
            assert plus[2] <= editor[0]+2 and editor[2] <= send[0]+2, (plus, editor, send)
            assert editor[2] - editor[0] >= .56 * expected_size[0], ("Draft space reserved for hidden tools", editor)
    return editor


def wait_clipboard_preview():
    # Android 15 的剪贴板预览含「快速分享」，可能盖住输入框。等它自行退出，不点系统按钮。
    start = time.monotonic()
    observed = False
    while time.monotonic() - start < 22:
        windows = shell("dumpsys", "window", "windows")
        visible = any("clipboardoverlay" in s.lower().replace(" ", "") and "Window{" in s
                      for s in windows.splitlines() if "Window #" in s)
        observed |= visible
        if not visible and time.monotonic() - start >= (1 if observed else 9):
            return
        time.sleep(.45)
    raise AssertionError("System clipboard preview still covers editor")


def clear_fixture_draft(expected):
    # Android 15 的组合键不一定把 Ctrl 传给编辑器。多行草稿重新聚焦时，光标可能落在中间。
    # 按固定长度清掉光标左侧，再从真实剩余后缀向右删。不能重新输入或发送原稿。
    assert expected and expected.isascii() and draft_text() == expected
    def press(key, count):
        for i in range(0, count, 12):
            shell("input", "keyevent", *([key] * min(count-i, 12)))
    press("KEYCODE_DEL", len(expected))
    suffix = draft_text()
    assert expected.endswith(suffix), "Backspace changed the untouched suffix"
    press("KEYCODE_FORWARD_DEL", len(suffix))
    assert draft_text() == "", "Fixture editor was not cleared"


def prepare_test_image():
    # 仅在场景开始前向一次性模拟器送入固定素材。ADB 中断时只重新准备相同文件，并读回全部字节。
    asset = Path("assets/screenshots/momentum-workspace-zh-CN.png")
    path = "/sdcard/Pictures/qa-image.png"
    expected = asset.read_bytes()
    for attempt in range(2):
        try:
            shell("mkdir", "-p", "/sdcard/Pictures")
            adb("push", str(asset), path)
            assert adb("exec-out", "cat", path) == expected, "ADB fixture image bytes differ"
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            if attempt:
                raise
            print("ADB setup interrupted:", type(error).__name__, flush=True)
            adb("wait-for-device")
            time.sleep(1)


def type_numbered_draft():
    # 保留真实按键和回车，不让词典在按下回车时把驼峰标识符改成英文短语。
    lines = ["20261231001500190017", "900105000016350000128003", "000301795", "000004", "82000501"]
    for i, text in enumerate(lines):
        if i:
            shell("input", "keyevent", "ENTER")
        shell("input", "text", text)
    expected = "\n".join(lines)
    assert draft_text() == expected, "Mismatch immediately after typing five lines"
    return expected


def paste_literal_draft():
    # 期望值来自固定文件，不能用编辑器里实际出现的值作为后续断言基准。
    expected = Path(__file__).with_name("composer-draft.txt").read_text(encoding="utf-8").removesuffix("\n")
    assert expected.startswith("DraftingAcrossDevices\n") and expected.count("\n") == 4
    shell("input", "keyevent", "KEYCODE_PASTE")
    assert draft_text() == expected, "Code block paste changed the literal draft"
    return expected


def rewrites_only(tmp):
    """Hold actual send receipts on a disposable peer. Explicit sends stay distinct from replacement drafts."""
    def select_all():
        shell("input", "keycombination", "KEYCODE_CTRL_LEFT", "KEYCODE_A")

    tap("桌面联调项目")
    tap("跨端连接检查")
    find("已读取电脑端会话")
    composer_layout(False, "")
    focus_editor()
    for turn, kind, replacement in [(1, "clear", "firstnext"), (2, "paste", "firstnext"), (3, "identical", "first")]:
        if turn > 1:
            select_all()
            if turn == 2:
                # 仅将上一轮模拟草稿放到隔离设备的剪贴板，随后用单次粘贴替换整个选区。
                shell("input", "keyevent", "KEYCODE_COPY")
                select_all()
            shell("input", "keyevent", "KEYCODE_DEL")
            assert draft_text() == ""
        shell("input", "text", "first")
        composer_layout(True, "first")
        (tmp / "qa-defer-ack").touch()
        tap("发送")
        await_marker(tmp / "qa-first-queued", turn)
        select_all()
        if kind == "paste":
            shell("input", "keyevent", "KEYCODE_PASTE")
        else:
            shell("input", "keyevent", "KEYCODE_DEL")
            assert draft_text() == ""
            shell("input", "text", replacement)
        assert draft_text() == replacement
        (tmp / "qa-defer-ack").unlink()
        wait_label(f"桌面确认消息 {turn}", timeout=25)
        composer_layout(True, replacement)
        assert (tmp / "qa-send-attempts").read_text().splitlines() == ["session.send"] * turn
        capture(f"rewrite-{turn}-{kind}")
    shell("input", "keyevent", "BACK")
    composer_layout(False, "first")
    tap("浏览项目")
    tap("跨端连接检查")
    composer_layout(False, "first")
    assert (tmp / "qa-send-attempts").read_text().splitlines() == ["session.send"] * 3
    (OUT / "rewrites.txt").write_text("PASS: clear and retype, whole-selection paste, retype identical message, reopen. Only three explicit sends.")


def composer_only(tmp):
    for width, density, mode in [(1080,440,"no"),(720,360,"yes")]:
        if mode == "yes":
            start(width, density, mode)
            tap("浏览项目")
        name = "composer-" + ("dark" if mode == "yes" else "light")
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("已读取电脑端会话")
        initial = composer_layout(False, "")
        capture(name+"-01-empty")
        focus_editor()
        composer_layout(True, "")
        tap("选择模型")
        initial_entry = find("联调供应商")
        find("当前 · 联调供应商 · Momentum Reasoning Long Model 2026")
        stable_entry = find("联调供应商")
        assert abs(sum(initial_entry[1::2]) - sum(stable_entry[1::2])) <= 24, ("Moving provider row", initial_entry, stable_entry)
        capture(name+"-02-menu")
        shell("input","keyevent","BACK")
        composer_layout(True, "")
        shell("input","keyevent","BACK")
        assert composer_layout(False, "") == initial
        x,y = center("android.widget.EditText")
        with record_synthetic(OUT, name+"-focus", adb):
            shell("input","tap",x,y)
            time.sleep(1.5)
            shell("input","keyevent","BACK")
        assert composer_layout(False, "") == initial
        tap("复制代码")
        wait_clipboard_preview()
        focus_editor()
        raised = composer_layout(True, "")
        capture(name+"-03-focused")
        draft = paste_literal_draft()
        large = composer_layout(True, draft)
        assert large[3]-large[1] > raised[3]-raised[1], (large, raised)
        capture(name+"-04-lines")
        shell("input","keyevent","BACK")
        compact = composer_layout(False, draft)
        assert compact[3]-compact[1] == initial[3]-initial[1], (initial,compact)
        capture(name+"-05-draft")
        tap("浏览项目")
        tap("跨端连接检查")
        composer_layout(False, draft)
        focus_editor()
        composer_layout(True, draft)
        tap("选择模型")
        find("联调供应商")
        bottom = find("思考强度")[3]
        draft_top = initial[1] - (large[3] - large[1])
        assert bottom <= draft_top, ("Model menu obscured the draft", bottom, draft_top)
        capture(name+"-06-focused-menu")
        tap("思考强度")
        find("高")
        find("低")
        capture(name+"-06a-thinking")
        shell("input","keyevent","BACK")
        find("当前 · 联调供应商 · Momentum Reasoning Long Model 2026")
        find("联调供应商")
        assert not (tmp / "qa-thinking-level").exists()
        assert not (tmp / "qa-switches").exists()
        shell("input","keyevent","BACK")
        composer_layout(True, draft)
        shell("input","keyevent","BACK")
        composer_layout(False, draft)
        if mode == "no":
            tap("添加附件")
            tap("上传图片")
            pick_qa_image()
            find("移除 qa-image.png")
            composer_layout(False, draft)
            capture(name+"-07-attachment")
            tap("移除 qa-image.png")
            composer_layout(False, draft)
        # 关闭菜单后继续真实按键输入。第二次编辑整段替换，仍逐字核对。
        focus_editor()
        composer_layout(True, draft)
        clear_fixture_draft(draft)
        typed = type_numbered_draft()
        composer_layout(True, typed)
        shell("input", "keyevent", "BACK")
        composer_layout(False, typed)
        capture(name+"-08-typed")
        assert not (tmp / "qa-send-attempts").exists()
        assert not (tmp / "qa-thinking-level").exists() and not (tmp / "qa-switches").exists()
        with (OUT / "composer.txt").open("a", encoding="utf-8") as log:
            log.write(f"{width}@{density} {mode} empty={initial} focus={raised} long={large} folded={compact} exact five-line mixed-case paste and typed numeric draft preserved; thinking dismissed; no switches or sends\n")
    # 底栏切走再从草稿返回，不重新请求会话，不隐式发送。
    tap("Mlin")
    wait_label("授权文档")
    tap("更多")
    find("新聊天")
    capture("navigation-more")
    tap("草稿")
    tap("跨端连接检查")
    composer_layout(False, typed)
    focus_editor()
    composer_layout(True, typed)
    tap("调整思考强度")
    left, top, right, bottom = find("思考强度滑块")
    assert right - left > 420 and bottom - top >= 100, (left, top, right, bottom)
    x, y = (left + right) // 2, (top + bottom) // 2
    commits = tmp / "qa-slider-commits"
    assert not commits.exists()
    with measure(shell, OUT, PACKAGE, "effort-max"):
        shell("input", "swipe", x, y, right-9, y, 620)
    await_marker(commits, 1)
    assert commits.read_text().splitlines() == ["max"]
    capture("effort-max")
    with record_synthetic(OUT, "effort-drag", adb):
        shell("input", "swipe", right-20, y, left+9, y, 950)
    await_marker(commits, 2)
    assert commits.read_text().splitlines() == ["max", "low"]
    for i, level in enumerate(("max","low","max"), 1):
        wait_label("等待电脑确认", present=False)
        a, b = (left+12,right-12) if level == "max" else (right-12,left+12)
        with measure(shell, OUT, PACKAGE, "effort-repeat-" + str(i)):
            shell("input", "swipe", a, y, b, y, 700)
        await_marker(commits, i+2)
        assert commits.read_text().splitlines() == ["max","low","max","low","max"][:i+2]
    wait_label("等待电脑确认", present=False)
    tap("完成")
    wait_label("调整思考强度")
    assert draft_text() == typed and not (tmp / "qa-send-attempts").exists()
    render_metrics(OUT)


def capture(name):
    data = adb("exec-out", "screencap", "-p")
    assert data.startswith(b"\x89PNG") and len(data) > 5000
    (OUT / (name + ".png")).write_bytes(data)
    actual = struct.unpack(">II", data[16:24])
    print("Captured", name, actual, flush=True)
    if name != "failure":
        assert actual == expected_size, (name, actual, expected_size, shell("wm", "size"))


def verify_preview_bars(light):
    # 状态栏时间与同一行背景对比。全屏预览是独立窗口，要在文件选择器返回后再次验证。
    raw = adb("exec-out", "screencap")
    width, height, fmt = struct.unpack("<III", raw[:12])
    offset = len(raw) - width * height * 4
    assert (width, height) == expected_size and fmt in (1,2) and offset in (12,16)
    def luma(x,y):
        i = offset + (width*y + x)*4
        return sum(raw[i:i+3]) / 3
    contrast = max((luma(width//2,y) - luma(x,y)) * (1 if light else -1)
                   for x in range(width//32, width//6) for y in range(4, width//21))
    assert contrast >= 70, ("Preview status icons are unreadable", light, contrast)


def runner_region():
    project = find("桌面联调项目")
    entries = [find("跨端连接检查"), find("执行中任务"),
               find("很长很长的历史会话标题，用于验证列表行高不会由于标题长度而变化")]
    assert all(abs(project[0] - row[0]) <= 2 for row in entries), ("Different text insets", project, entries)
    x, y, right, bottom = find("任务执行中")
    if right - x > 100:  # Compose may merge the Canvas semantics with its row.
        density = float(re.findall(r"(\d+)", shell("wm", "density"))[-1]) / 160
        center_x, center_y = right - 24 * density, (y + bottom) / 2
        x, right = round(center_x - 8*density), round(center_x + 8*density)
        y, bottom = round(center_y - 6*density), round(center_y + 6*density)
    edge = find("关闭项目侧栏")[0]
    assert x > .81 * edge and right < edge and all(row[2] <= x for row in entries), (entries, edge, x, right)
    assert abs(y + bottom - sum(entries[1][1::2])) <= 4, (y, bottom, entries)
    return (x, y, right, bottom), entries


def runner_pixels(marker):
    """Measure the three separate dots using real Android compositor pixels."""
    raw = adb("exec-out", "screencap")
    width, height, fmt = struct.unpack("<III", raw[:12])
    assert (width, height) == expected_size and fmt in (1, 2), (width, height, fmt)
    offset = len(raw) - width * height * 4
    assert offset in (12, 16), offset
    x, y, right, bottom = marker
    def rgb(col, row):
        pos = offset + (row * width + col) * 4
        return raw[pos:pos+3]
    bg = rgb(x - 3, y)
    groups = []
    for col in range(x, right):
        points = [row for row in range(y, bottom) if sum(abs(p - q) for p, q in zip(rgb(col, row), bg)) > 80]
        if not points:
            continue
        if not groups or groups[-1][0] != col - 1:
            groups.append([col, []])
        groups[-1][0] = col
        groups[-1][1].extend(points)
    assert len(groups) == 3, ("Expected exactly three visible dots", marker, len(groups))
    return tuple(round(sum(rows) / len(rows), 1) for _, rows in groups)


def check_runner(prefix):
    marker, rows = runner_region()
    frames = []
    for _ in range(9):
        frames.append(runner_pixels(marker))
        if len(frames) >= 3 and any(max(track) - min(track) >= 1.0 for track in zip(*frames)):
            break
        time.sleep(.16)
    (OUT / (prefix + "-dots.txt")).write_text(str(dict(text=rows, trailing=marker, centers=frames)), encoding="utf-8")
    assert any(max(track) - min(track) >= 1.0 for track in zip(*frames)), ("No vertical movement", frames)
    return rows


def scanner_line_y():
    # Actual compositor pixels, not a synthetic rendering / accessibility assertion.
    raw = adb("exec-out", "screencap")
    width, height, fmt = struct.unpack("<III", raw[:12])
    assert (width, height) == expected_size and fmt in (1, 2)
    offset = len(raw) - width * height * 4
    assert offset in (12, 16)
    # CSS reference's fully saturated bright-green middle; distinguish the narrow
    # sweep from broad coloured regions in the Android emulated camera feed.
    candidates = []
    for y in range(height // 5, 4 * height // 5):
        i = offset + (y * width + width // 2) * 4
        r, g, b = raw[i:i+3]
        if abs(r - 61) <= 10 and g >= 245 and abs(b - 150) <= 12:
            candidates.append(y)
    groups = []
    for y in candidates:
        if not groups or y != groups[-1][-1] + 1:
            groups.append([])
        groups[-1].append(y)
    narrow = [group for group in groups if 1 <= len(group) <= 14]
    if len(narrow) == 1:
        return narrow[0][len(narrow[0]) // 2]
    return None


def start(width, density, mode):
    global expected_size
    # Portrait 9:19.5 reduces to 6:13. Check the raw PNG, not just wm settings.
    expected_size = (width, width * 13 // 6)
    size = "%dx%d" % expected_size
    shell("am", "force-stop", PACKAGE)
    shell("wm", "size", size)
    shell("wm", "density", density)
    if os.environ.get("QA_MINIMUM_ONLY") != "true":
        shell("cmd", "uimode", "night", mode)
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity")
    find("浏览项目")


def open_chat():
    tap("浏览项目")
    find("项目与会话")
    tap("Momentum")
    header = find("浏览项目")
    # 小屏或三键导航时会话默认定位到最新消息，先滚回开头再核对标题与正文边界。
    if not has_label("帮我梳理一下手机聊天页的改进方案。") or find("帮我梳理一下手机聊天页的改进方案。")[1] < header[3]:
        w, h = expected_size
        shell("input", "swipe", w//2, h//3, w//2, 3*h//4, 400)
    message = find("帮我梳理一下手机聊天页的改进方案。")
    editor = find("android.widget.EditText")
    assert header[3] <= message[1] < message[3] <= editor[1]
    return editor


def await_marker(path, count, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists() and len(path.read_text().splitlines()) >= count:
            return
        time.sleep(.1)
    raise AssertionError(f"Missing fixture completion {path.name} #{count}")


def center(label):
    x, y, r, b = find(label)
    return (x + r) // 2, (y + b) // 2


def connection_log():
    return shell("logcat", "-d", "-v", "raw", "-s", "MomentumLink:I").splitlines()


def pause_activity():
    # 只等 onStop，避免 UIAutomator 等待桌面动画的时间把快速切回变成缓存冻结。
    prior = set(connection_log())
    shell("input", "keyevent", "HOME")
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        for line in connection_log():
            if line not in prior and line.endswith("service=false visibility") and "foreground=false" in line:
                return int(line.split()[0].split("=")[1])
        time.sleep(.1)
    raise AssertionError("Expected activity to enter background without an ongoing task")


def foreground_again(paused_at):
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity")
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        for line in reversed(connection_log()):
            if line.startswith("ms=") and "foreground=true" in line and line.endswith(" visibility"):
                duration = int(line.split()[0][3:]) - paused_at
                if duration > 0:
                    return duration
        time.sleep(.1)
    raise AssertionError("Expected to resume the same activity")


def freezer_events():
    # 只读隔离模拟器中的本应用进程事件，落盘时只保留计数。
    rows = shell("logcat", "-d", "-b", "events", "-s", "am_freeze:I", "am_unfreeze:I").splitlines()
    return [line for line in rows if PACKAGE in line and "am_freeze" in line]


def effective_background_policy():
    # 只解析当前模拟器应用的有效限制，原始 dumpsys 和系统 UID 不写入产物。
    app = shell("cmd", "package", "list", "packages", "-U", PACKAGE)
    uid = re.search(r"package:" + re.escape(PACKAGE) + r"\s+uid:(\d+)", app)
    if not uid:
        return "UNKNOWN"
    current = shell("dumpsys", "netpolicy").partition("Status for all known UIDs:")[2]
    for row in current.splitlines():
        if re.match(r"^\s*UID\s*[=: ]\s*" + uid[1] + r"\b", row):
            if "blocked_state=null" in row:
                return "NO_ENTRY"
            match = re.search(r"effective=([A-Z_|0-9]+)", row)
            if match:
                return match[1]
    return "UNKNOWN"


def check_cached_return(tmp, quick_ms):
    tap("浏览项目")
    tap("跨端连接检查")
    find("电脑只收到首条消息")
    assert draft_text() == "next"
    before = set(freezer_events())
    visible_policy = effective_background_policy()
    paused = pause_activity()
    time.sleep(17)
    background_policy = effective_background_policy()
    frozen = len(set(freezer_events()) - before)
    frozen_list = shell("dumpsys", "activity", "processes").partition("Apps frozen:")[2]
    listed = PACKAGE in frozen_list.split("\n\n", 1)[0]
    # 下次前台状态读取必须得到电脑的确认，光看缓存无法证明连接恢复。
    (tmp / "qa-resume-read").touch()
    duration = foreground_again(paused)
    await_marker(tmp / "qa-resume-ok", 1, timeout=30)
    restored_policy = effective_background_policy()
    find("电脑只收到首条消息")
    assert draft_text() == "next"
    assert (tmp / "qa-first-queued").read_text().splitlines() == ["one"]
    records = [s for s in connection_log() if s.startswith("ms=") and int(s.split()[0][3:]) >= paused]
    opened = [s for s in records if s.endswith(" opening")]
    lost = [s for s in records if " closed reason=" in s]
    count = len((tmp / "qa-connections").read_text().splitlines())
    (OUT / "background.txt").write_text(
        f"quick_ms={quick_ms} cached_ms={duration} system_freezes={frozen} frozen_list={listed} "
        f"closed={len(lost)} opens_after_pause={len(opened)} authenticated_total={count}\n"
        f"visible={visible_policy} background={background_policy} restored={restored_policy}\n")
    assert all("foreground=true" in s for s in opened), "Redialed in background without a task"
    if lost:
        blocked = ("APP_BACKGROUND" in background_policy.split("|")
                   and visible_policy in {"NONE", "NO_ENTRY"} and restored_policy in {"NONE", "NO_ENTRY"})
        assert frozen or listed or blocked, "No system freeze or background network restriction observed"
        assert len(lost) == 1 and "socket-aborted" in lost[0] and "foreground=false" in lost[0], lost
        assert len(opened) == 1 and count == 2, "Expected a single recovery after the system restriction"
    else:
        assert not opened and count == 1, "Healthy transport replaced"
    capture("continuity-05-resumed")


def dock_interaction(mode):
    """长按后悬停、拖动、松手切换。只记录未配对的离线工作区。"""
    x, y = center("会话")
    end, _ = center("更多")
    assert y < expected_size[1] - 45
    print("Dock gesture", mode, x, y, end, flush=True)
    with measure(shell, OUT, PACKAGE, f"dock-{mode}"):
        shell("input", "draganddrop", x, y, end, y, 1400)
    find("我的电脑")
    assert not has_label("项目与会话"), "Dock gesture opened the project drawer"
    tap("会话")
    find("浏览项目")
    x, y = center("会话")
    # 启动后与重复滑动分开测量，避免把录屏开销计入动画。
    with measure(shell, OUT, PACKAGE, f"dock-repeat-{mode}"):
        shell("input", "draganddrop", x, y, end, y, 1400)
    find("我的电脑")
    tap("会话")
    find("浏览项目")
    with record_synthetic(OUT, f"dock-{mode}", adb):
        shell("input", "draganddrop", x, y, end, y, 2350)
    find("我的电脑")
    renderer = shell("logcat", "-d", "-s", "MomentumDock:I")
    (OUT / "renderer.txt").write_text(renderer)
    # 慢设备可以在首次启动昂贵的折射着色器前直接选用 Canvas。
    if int(shell("getprop", "ro.build.version.sdk")) >= 33:
        assert "native AGSL" in renderer or "canvas before drag" in renderer, renderer
        assert re.search(r"samples=[1-6] late=", renderer), "The window has not reported any completed frames"
    else:
        assert "canvas only" in renderer and "native AGSL" not in renderer, renderer
    capture(f"experience-mine-{mode}")


def experience_only():
    # Only disposable QA data. Never pair, check online updates, or capture pairing credentials.
    for mode in ("no", "yes"):
        start(1080, 440, mode)
        for repeat in range(3):
            xy = center("展开工作卡片")  # Resolve labels before measuring; XML dumps are expensive.
            with measure(shell, OUT, PACKAGE, f"card-{mode}-{repeat+1}"):
                shell("input", "tap", *xy)
            find("工作总览")
            shell("input", "keyevent", "BACK")
            find("展开工作卡片")
        xy = center("展开工作卡片")
        capture(f"experience-deck-rest-{mode}")
        with measure(shell, OUT, PACKAGE, f"drag-{mode}"):
            shell("input", "swipe", 520, xy[1], 520, 380, 640)
        find("工作总览")
        capture(f"experience-deck-open-{mode}")
        shell("input", "swipe", 520, 510, 520, 1590, 580)
        find("展开工作卡片")
        with record_synthetic(OUT, f"card-{mode}", adb):
            shell("input", "swipe", 520, xy[1], 520, 380, 850)
            time.sleep(.65)
            shell("input", "swipe", 520, 510, 520, 1590, 930)
        find("展开工作卡片")
        dock_interaction(mode)
        tap("关于与更新")
        find("检查更新")
        find("启动时检查更新")
        tap("下载来源")
        find("GitHub 官方")
        find("GH-Proxy 镜像")
        tap("GH-Proxy 镜像" if mode == "no" else "GitHub 官方")
        find("检查更新")
        tap("版本渠道")
        find("正式版")
        find("正式版和候选版")
        tap("正式版和候选版" if mode == "no" else "正式版")
        find("检查更新")
        find("GH-Proxy 镜像" if mode == "no" else "GitHub 官方")
        find("正式版和候选版" if mode == "no" else "正式版")
        capture(f"experience-profile-{mode}")
        shell("input", "keyevent", "BACK")
        tap("会话")
        open_chat()
        tap("android.widget.EditText")
        x, y, right, bottom = editing_model_bounds()
        xy = (x + right) // 2, (y + bottom) // 2
        assert draft_text() == ""
        with measure(shell, OUT, PACKAGE, f"model-menu-{mode}"):
            shell("input", "tap", *xy)
        find("GPT-5")
        capture(f"experience-chat-menu-{mode}")
        shell("input", "keyevent", "BACK")
    render_metrics(OUT)
    (OUT / "experience.txt").write_text("PASS: native home cards, dock drag and renderer, profile updater choices (no network/install), "
        "chat menu, sampled frames and separate motion video. See device metadata.\n",
        encoding="utf-8")


def minimum_only():
    assert shell("getprop", "ro.build.version.sdk") == "24"
    # API 24 的 screencap 输出物理面板分辨率，保持显示与触摸坐标一致。
    start(1080, 440, "no")
    find("展开工作卡片")
    capture("minimum-home")
    tap("展开工作卡片")
    find("工作总览")
    tap("收起卡片")
    find("展开工作卡片")
    tap("更多")
    find("我的电脑")
    tap("关于与更新")
    find("检查更新")
    capture("minimum-updates")
    shell("input", "keyevent", "BACK")
    tap("会话")
    open_chat()
    tap("android.widget.EditText")
    editing_model_bounds()
    tap("选择模型")
    find("GPT-5")
    capture("minimum-chat")
    (OUT / "minimum.txt").write_text("PASS: API 24 launch, card, profile, update, chat and model popup.\n")


def edges_only():
    """只修改一次性模拟器，核对系统栏实际像素与交互控件的物理边界。"""
    evidence = []
    for mode, theme in (("threebutton", "no"), ("gestural", "yes"), ("gestural", "no")):
        overlay = "com.android.internal.systemui.navbar." + mode
        shell("cmd", "overlay", "enable-exclusive", "--category", overlay)
        time.sleep(1.4)
        assert "[x] " + overlay in shell("cmd", "overlay", "list")
        start(720, 320, theme)
        find("展开工作卡片")
        raw = adb("exec-out", "screencap")
        w, h, fmt = struct.unpack("<III", raw[:12])
        stride = len(raw)-w*h*4
        assert (w, h) == expected_size and fmt in (1, 2) and stride in (12, 16)
        def rgb(x, y):
            i = stride + 4 * (y*w+x)
            return tuple(raw[i:i+3])
        # 中央的状态栏空白区、导航条边缘避开时间、图标、手势条与底栏阴影。
        top = rgb(w//2, 12)
        underneath = rgb(w//2, 68)
        bottom = rgb(12, h-8)
        above = rgb(12, h-195)
        evidence.append((mode,top,underneath,bottom,above))
        assert max(abs(x-y) for x,y in zip(top, underneath)) < 15, evidence
        # 三键区要求实际可读；手势导航要求背景无色差。
        if mode == "gestural":
            assert max(abs(x-y) for x,y in zip(bottom, above)) < 15, evidence
        system = shell("dumpsys", "window", "windows")
        (OUT / f"appearance-{mode}.txt").write_text("\n".join(line.strip() for line in system.splitlines()
            if any(key in line for key in ("appearance=", "mAppearance=", "APPEARANCE_", "LIGHT_NAVIGATION_BARS"))))

        assert find("浏览项目")[1] >= 42
        assert find("更多")[3] <= h-(80 if mode == "threebutton" else 38)
        # 同一行采样对比，防止渐变本身被错认成导航键。
        contrast = [abs(x-y) for a in range(w//2-15, w//2+15) for b in range(h-85, h-5)
                    for x,y in zip(rgb(a,b), rgb(12,b))]
        evidence.append((mode, "system indicator contrast", max(contrast)))
        (OUT / "insets.txt").write_text(str(evidence))
        capture("insets-"+mode+"-"+theme)
        open_chat()
        tap("android.widget.EditText")
        editing_model_bounds()
        assert find("发送")[3] < h-220
        assert not has_label("更多")
        capture("insets-ime-"+mode+"-"+theme)
        shell("input", "keyevent", "BACK")
        wait_label("选择模型", present=False)
    shell("settings", "put", "system", "font_scale", "1.35")
    shell("settings", "put", "global", "animator_duration_scale", "0")
    start(720, 320, "no")
    tap("展开工作卡片")
    find("工作总览")
    capture("insets-large-font")
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    tap("更多")
    find("我的电脑")
    if not has_label("通知只显示状态，隐藏项目名和正文。"):
        shell("input", "swipe", 360, 1140, 360, 370, 470)
    note = find("通知只显示状态，隐藏项目名和正文。")
    assert note[3] <= find("会话")[1], note
    capture("insets-mine-large-font")
    assert all(v[2] >= 65 for v in evidence if v[1] == "system indicator contrast"), evidence
    (OUT / "insets.txt").write_text(str(evidence) + "\nPASS: 3-button, gesture navigation, keyboard, large font, disabled animation.\n")


def assistant_only():
    tmp = Path(os.environ["RUNNER_TEMP"])
    start(1080, 440, "no")
    tap("Mlin")
    find("随身的 Mlin")
    find("连接电脑")
    assert not has_label("发送给 Mlin")
    capture("assistant-01-offline")
    tap("会话")
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity",
          "--es", "qaPairingUri", shlex.quote((tmp / "qa-uri").read_text()))
    tap("设备管理")
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。")
    (tmp / "qa-approve").touch()
    tap("完成")
    tap("Mlin")
    find("请求电脑确认")
    capture("assistant-02-consent")
    tap("授权文档")
    tap("notes.md")
    find("限时授权文档内容")
    capture("assistant-03-document")
    shell("input", "keyevent", "HOME")
    # 确认切到了桌面，避免 AM 在 HOME 过渡尚未开始时把同一 Activity 直接带回前台。
    wait_label("限时授权文档内容", present=False)
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity")
    find("刷新")
    assert not has_label("限时授权文档内容")
    tap("返回")
    (tmp / "qa-mlin-hold").touch()
    tap("请求电脑确认")
    await_marker(tmp / "qa-mlin-prompts", 1)
    approved_at = time.monotonic()
    assert any(re.search(r"确认码 [A-F0-9]{6}", node.get("text", "")) for node in tree().iter("node"))
    (tmp / "qa-mlin-hold").unlink()
    wait_label("发送给 Mlin")
    focus_editor()
    editor = composer_layout(True, "", mlin=True)
    shell("input", "keyevent", "BACK")
    compact = composer_layout(False, "", mlin=True)
    capture("assistant-03a-empty")
    assert editor[3]-editor[1] > compact[3]-compact[1], (editor, compact)
    focus_editor()
    composer_layout(True, "", mlin=True)
    draft = type_numbered_draft()
    composer_layout(True, draft, mlin=True)
    capture("assistant-03b-expanded")
    shell("input","keyevent","BACK")
    folded = composer_layout(False, draft, mlin=True)
    assert compact[3]-compact[1] == folded[3]-folded[1], (compact, folded)
    capture("assistant-03c-folded")
    focus_editor()
    composer_layout(True, draft, mlin=True)
    clear_fixture_draft(draft)
    assert not (tmp / "qa-send-attempts").exists()
    shell("input", "text", "question")
    tap("发送给 Mlin")
    wait_label("本机发起的助手回复", timeout=25)
    find("question")
    capture("assistant-04-chat")
    assert (tmp / "qa-send-attempts").read_text().splitlines() == ["mlin.chat.send"]
    focus_editor()
    shell("input", "text", "walk")
    tap("发送给 Mlin")
    wait_label("散步结束，沿原路回到车站。", timeout=25)
    shell("input", "keyevent", "BACK")
    wait_label("会话")
    with record_synthetic(OUT, "mlin-reading", adb):
        shell("input", "swipe", 420, 660, 420, 1680, 860)
    wait_label("回到最新消息")
    capture("assistant-04a-reading")
    assert not has_label("会话权限") and not has_label("选择模型")
    tap("回到最新消息")
    wait_label("回到最新消息", present=False)
    find("散步结束，沿原路回到车站。")
    assert (tmp / "qa-send-attempts").read_text().splitlines() == ["mlin.chat.send"] * 2
    (tmp / "qa-cut-relay").touch()
    await_marker(tmp / "qa-relay-cut", 1)
    wait_label("发送给 Mlin", present=False)
    (tmp / "qa-restore-relay").touch()
    await_marker(tmp / "qa-connections", 2, timeout=40)
    wait_label("发送给 Mlin")
    assert not has_label("本机发起的助手回复")
    start(1080, 440, "no")
    tap("Mlin")
    wait_label("发送给 Mlin")
    assert any("已长期授权" in node.get("text", "") for node in tree().iter("node"))
    assert (tmp / "qa-mlin-prompts").read_text().splitlines() == ["prompt"]
    assert (tmp / "qa-mlin-sent").read_text().splitlines() == ["sent", "sent"]
    capture("assistant-05-restored")
    (tmp / "qa-revoke-mlin").touch()
    wait_label("电脑已撤销本机的 Mlin 对话授权。")
    find("请求电脑确认")
    assert not has_label("发送给 Mlin")
    tap("授权文档")
    find("notes.md")
    tap("返回")
    # 再次请求仍遵守桌面端防重复弹窗的 15 秒间隔。
    time.sleep(max(0, approved_at + 15.1 - time.monotonic()))
    tap("请求电脑确认")
    wait_label("发送给 Mlin")
    tap("撤销授权")
    find("撤销 Mlin 对话授权？")
    tap("撤销授权")
    wait_label("已撤销本机的 Mlin 对话授权。")
    start(1080, 440, "no")
    tap("Mlin")
    wait_label("请求电脑确认")
    assert not has_label("发送给 Mlin")
    assert (tmp / "qa-mlin-prompts").read_text().splitlines() == ["prompt", "prompt"]
    (tmp / "qa-revoke").touch()
    wait_label("配对已失效，请重新扫码")
    tap("知道了")
    find("连接电脑")
    (OUT / "assistant.txt").write_text("PASS: isolated pairing, document privacy, consent, two explicit sends, long reply scroll and return, relay reconnect, app restart, independent desktop and phone revocation, unpair.\n")


def real_tasks():
    tmp = Path(os.environ["RUNNER_TEMP"])
    start(1080, 440, "no")
    shell("pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS")
    tap("更多")
    find("任务动态")
    tap("任务动态")
    find("有任务时通知你")
    assert not has_label("演示任务动态")
    tap("会话")
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity",
          "--es", "qaPairingUri", shlex.quote((tmp / "qa-uri").read_text()))
    tap("设备管理")
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。")
    (tmp / "qa-approve").touch()
    tap("完成")
    wait_label("正在进行 · 1")
    # 等待系统接管真实会话消息服务，再将应用移至后台。
    for _ in range(15):
        if "remote conversation active" in shell("logcat", "-d", "-s", "MomentumTasks:I"):
            break
        time.sleep(.4)
    else:
        raise AssertionError("active paired conversation did not start user-enabled message delivery")
    shell("input", "keyevent", "HOME")
    shell("cmd", "statusbar", "expand-notifications")
    find_system("任务进行中")
    capture("tasks-01-running")
    # 只有已经在跟踪真实任务的前台服务可在后台短暂恢复；此时不打开 Activity。
    assert (tmp / "qa-connections").read_text().splitlines() == ["connected"]
    (tmp / "qa-cut-relay").touch()
    await_marker(tmp / "qa-relay-cut", 1)
    find_system("正在恢复电脑连接", timeout=25)
    capture("tasks-01b-offline")
    (tmp / "qa-restore-relay").touch()
    await_marker(tmp / "qa-connections", 2, timeout=40)
    find_system("任务进行中", timeout=35)
    assert not has_system_label("正在恢复电脑连接")
    assert (tmp / "qa-connections").read_text().splitlines() == ["connected", "connected"]
    capture("tasks-01c-recovered")
    (tmp / "qa-task-waiting").touch()
    find_system("有任务等待你确认", timeout=40)
    assert not has_system_label("任务进行中")
    capture("tasks-02-waiting")
    # 等待输入时停止前台服务。用户从通知回到真实会话后再回答。
    tap_system("有任务等待你确认")
    find("执行中任务")
    find("已读取电脑端会话")
    tap("继续任务")
    tap("提交回答")
    await_marker(tmp / "qa-task-answered", 1)
    wait_label("等待你的回答", present=False)
    assert not (tmp / "qa-task-waiting").exists()
    shell("cmd", "statusbar", "expand-notifications")
    find_system("本轮任务已结束", timeout=40)
    assert not has_system_label("执行中任务") and not has_system_label("桌面联调项目")
    capture("tasks-03-ended")
    tap_system("本轮任务已结束")
    find("执行中任务")
    find("已读取电脑端会话")
    capture("tasks-04-opened")
    assert (tmp / "qa-project-open-count").read_text() == "0"
    tap("浏览项目")
    tap("更多")
    tap("任务动态")
    find("跟踪运行进度和待确认事项")
    (OUT / "task-state.txt").write_text(shell("logcat", "-d", "-s", "MomentumTasks:I"), encoding="utf-8")
    (OUT / "tasks.txt").write_text("PASS: paired desktop summaries, one background recovery, running/waiting/ended, private notification, exact session return, disable.\n")


def home_only():
    shell("setprop", "log.tag.MomentumSwipe", "DEBUG")
    start(1080, 440, "no")
    find("展开工作卡片")
    assert not any(n.get("class") == "android.widget.EditText" and n.get("package") == PACKAGE for n in tree().iter("node"))
    capture("home-01-unpaired-light")
    tap("展开工作卡片")
    find("工作总览")
    find("设备管理")
    capture("home-02-expanded-light")
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    # 展开还在吸附时立刻横滑，切回后仍是完整展开态。
    x, y = center("展开工作卡片")
    with measure(shell, OUT, PACKAGE, "page-takeover"):
        shell(f"input tap {x} {y}; sleep .06; input swipe 835 {y} 165 {y} 500")
    wait_label("随身的 Mlin", timeout=20)
    assert not has_label("项目与会话")
    with measure(shell, OUT, PACKAGE, "page-return"):
        shell("input", "swipe", 165, 550, 895, 550, 530)
    find("工作总览")
    tap("收起卡片")
    find("展开工作卡片")
    # 按屏幕位置排序：侧栏、会话、Mlin、更多。两端不循环。
    shell("input", "swipe", 250, 500, 320, 500, 400)
    time.sleep(.5)
    find("展开工作卡片")
    assert not has_label("项目与会话")
    with record_synthetic(OUT, "home-left-panel", adb):
        shell("input", "swipe", 200, 560, 900, 560, 660)
        time.sleep(.7)
    find("项目与会话")
    find("搜索项目")
    capture("nav-01-left-panel")
    shell("input", "swipe", 760, 600, 120, 600, 450)
    wait_label("项目与会话", present=False)
    find("展开工作卡片")
    for _ in range(2):
        # 连续快速拉出、返回；不能误入“更多”，也不能把关闭动作传给横向翻页。
        shell("input", "swipe", 200, 540, 910, 540, 150)
        find("项目与会话")
        shell("input", "keyevent", "BACK")
        wait_label("项目与会话", present=False)
        find("展开工作卡片")
    for direction, labels in (
        ((800, 200), ["随身的 Mlin", "我的电脑"]),
        ((300, 870), ["随身的 Mlin", "展开工作卡片"]),
    ):
        for label in labels:
            shell("input", "swipe", direction[0], 560, direction[1], 560, 510)
            wait_label(label, timeout=16)
            assert not has_label("项目与会话"), "Internal paging opened a drawer"
        if labels[-1] == "我的电脑":
            anchor = find("我的电脑")
            with record_synthetic(OUT, "profile-end", adb):
                shell("input swipe 870 568 160 568 175; input swipe 870 568 160 568 170")
                time.sleep(.6)
            assert find("我的电脑") == anchor, "Last tab wrapped or shifted"
            assert not has_label("项目与会话")
            capture("nav-02-right-stop")
    if os.environ.get("QA_GESTURES_ONLY") == "true":
        # 不重新注入失败的输入，每次操作都单独断言。覆盖不同速度和连续开合后的首次切换。
        for duration in (150, 510, 810):
            shell("input", "swipe", 200, 540, 910, 540, 165)
            find("项目与会话")
            shell("input", "keyevent", "BACK")
            wait_label("项目与会话", present=False)
            find("展开工作卡片")
            for left, name in ((True, "随身的 Mlin"), (True, "我的电脑"),
                               (False, "随身的 Mlin"), (False, "展开工作卡片")):
                x, end = (800, 200) if left else (260, 860)
                shell("input", "swipe", x, 560, end, 560, duration)
                wait_label(name, timeout=16)
                assert not has_label("项目与会话")
        (OUT / "gestures.txt").write_text("PASS: both boundaries, repeated home drawer and 150/510/810 ms crossings without input retries.")
        return
    shell("setprop", "log.tag.MomentumSwipe", "SUPPRESS")
    with record_synthetic(OUT, "tab-swipe", adb):
        shell("input", "swipe", 800, 560, 170, 560, 800)
        time.sleep(.6)
        shell("input", "swipe", 250, 560, 950, 560, 800)
    tap("会话")
    find("展开工作卡片")
    tap("浏览项目")
    find("项目与会话")
    tap("关闭项目侧栏")
    find("展开工作卡片")
    # Vertical motion may scroll, but cannot open the horizontal drawer.
    shell("input", "swipe", 500, 1000, 500, 450, 550)
    assert not has_label("项目与会话")
    find("工作总览")
    shell("input", "swipe", 520, 510, 520, 1590, 580)
    find("展开工作卡片")
    tmp = Path(os.environ["RUNNER_TEMP"])
    (tmp / "qa-home-pending").touch()
    (tmp / "qa-home-hold").touch()
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity",
          "--es", "qaPairingUri", shlex.quote((tmp / "qa-uri").read_text()))
    tap("设备管理")
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。")
    (tmp / "qa-approve").touch()
    tap("完成")
    await_marker(tmp / "qa-home-requested", 1)
    # 最后一个项目仍在途中，既不露出前两个项目的一半结果，也不提前展示随后会移动的操作。
    find("正在同步项目")
    pending_center = center("展开工作卡片")
    capture("home-02a-compact-sync")
    tap("展开工作卡片")
    find("工作总览")
    assert not has_label("新任务") and not has_label("等待确认 · 1")
    capture("home-02b-last-project-pending")
    (tmp / "qa-home-hold").unlink()
    wait_label("等待确认 · 1")
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    assert not has_label("已归档历史")
    find("3 个项目")
    capture("home-03-paired-compact")
    # 在有真实摘要的卡片组上单独记录连续拖动的帧时间。
    settled_center = center("展开工作卡片")
    (OUT / "home-anchors.txt").write_text(f"pending {pending_center}, complete {settled_center}\n")
    assert abs(pending_center[1] - settled_center[1]) <= 2, (pending_center, settled_center)
    start_y = settled_center[1]
    with measure(shell, OUT, PACKAGE, "deck-live-drag"):
        shell("input", "swipe", 520, start_y, 520, start_y - 460, 820)
    find("工作总览")
    find("等待确认 · 1")
    find("正在进行 · 1")
    capture("home-04-paired-expanded")
    tap("查看全部任务 · 2")
    find("全部任务")
    find("等待用户确认的测试任务")
    find("执行中任务")
    assert not has_label("已归档历史")
    capture("home-04a-all-work")
    tap("关闭")
    wait_label("全部任务", present=False)
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    with measure(shell, OUT, PACKAGE, "deck-repeat-drag"):
        shell("input", "swipe", 520, start_y, 520, start_y - 460, 820)
    find("工作总览")
    find("等待确认 · 1")
    for index in range(2, 4):
        shell("input", "keyevent", "BACK")
        find("展开工作卡片")
        with measure(shell, OUT, PACKAGE, f"deck-repeat-{index}-drag"):
            shell("input", "swipe", 520, start_y, 520, start_y - 460, 820)
        find("工作总览")
        find("等待确认 · 1")
    render_metrics(OUT)
    # 只录隔离测试项目的工作卡片，不录配对码、个人项目或真实消息。
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    with record_synthetic(OUT, "work-cards", adb):
        shell("input", "swipe", 520, start_y, 520, start_y - 470, 770)
        time.sleep(.45)
        shell("input", "swipe", 530, 500, 530, 1380, 680)
        time.sleep(.32)
        shell("input", "swipe", 520, start_y, 520, start_y - 470, 570)
    find("工作总览")
    assert (tmp / "qa-project-open-count").read_text() == "0", "Home opened a desktop window in background"
    # Show lower cards without opening any project and confirm genuine idle activity label.
    for _ in range(4):
        if has_label("最近活动"): break
        shell("input", "swipe", 600, 1600, 600, 600, 400)
    find("最近活动")
    capture("home-05-recent")
    assert not has_label("已归档历史")
    # New-task CTA must navigate to the existing real project picker.
    for _ in range(5):
        if has_label("选择项目"): break
        shell("input", "swipe", 600, 1600, 600, 600, 400)
    tap("选择项目")
    find("新建会话")
    find("桌面联调项目")
    capture("home-05a-select-project")
    tap("辅助项目")
    find("新会话")
    find("会话菜单")
    assert not has_label("项目与会话")
    tap("会话菜单")
    tap("回到首页")
    find("浏览项目")
    start(720, 320, "yes")
    wait_label("等待确认 · 1")
    capture("home-06-dark-compact")
    tap("展开工作卡片")
    find("工作总览")
    find("等待确认 · 1")
    capture("home-07-dark-expanded")
    (tmp / "qa-cut-relay").touch()
    wait_label("正在恢复连接，任务状态暂不可用。")
    assert not has_label("正在进行 · 1")
    capture("home-08-offline")
    (tmp / "qa-restore-relay").touch()
    wait_label("等待确认 · 1", timeout=80)
    assert (tmp / "qa-project-open-count").read_text() == "0"
    # Card is not a mock: it opens the actual registered conversation.
    for _ in range(4):
        if has_label("查看进度"): break
        shell("input", "swipe", 350, 1200, 350, 550, 400)
    tap("查看进度")
    find("已读取电脑端会话")
    find("android.widget.EditText")
    capture("home-09-real-chat")
    tap("停止")
    tap("继续运行")
    assert not (tmp / "qa-stopped").exists()
    tap("停止")
    tap("停止任务")
    await_marker(tmp / "qa-stopped", 1)
    wait_label("停止", present=False)
    assert (tmp / "qa-stopped").read_text().strip() == "1"
    tap("会话菜单")
    tap("回到首页")
    wait_label("新建会话")
    assert not has_label("查看全部任务 · 2")
    if has_label("收起卡片"):
        shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    capture("home-10-direct")
    tap("新建会话")
    find("选择一个项目")
    find("辅助项目")
    shell("input", "keyevent", "BACK")
    find("展开工作卡片")
    (OUT / "home-ui.txt").write_text(
        "PASS: bounded home/Mlin/profile paging, fast repeated home drawer, profile edge stop, vertical cards, light/dark handheld view, "
        "authorized real home summaries w/no project opens and no archives, pending/running/recent, stable stack anchor, new-task picker and quick action, "
        "actual relay cut/recover and real chat card navigation.\n", encoding="utf-8")


try:
    time.sleep(6)  # Let System UI finish booting before changing display metrics.
    if os.environ.get("QA_EXPERIENCE_ONLY") == "true":
        experience_only()
        sys.exit(0)
    if os.environ.get("QA_HOME_ONLY") == "true":
        home_only()
        sys.exit(0)
    if os.environ.get("QA_MINIMUM_ONLY") == "true":
        minimum_only()
        sys.exit(0)
    if os.environ.get("QA_EDGES_ONLY") == "true":
        edges_only()
        sys.exit(0)
    if os.environ.get("QA_ASSISTANT_ONLY") == "true":
        assistant_only()
        sys.exit(0)
    if os.environ.get("QA_TASKS_ONLY") == "true":
        real_tasks()
        sys.exit(0)
    # Real image fixture for the system picker used by the attachment checks.
    prepare_test_image()
    try:
        shell("content", "call", "--uri", "content://media", "--method", "scan_file", "--arg", "/sdcard/Pictures/qa-image.png")
    except Exception:
        pass  # The Images root lists MediaStore images; the system watcher usually indexes adb pushes too.
    if os.environ.get("QA_SESSION_ONLY") != "true":
        start(1080, 440, "no")
        capture("01-home")
        left = find("会话")
        mid = find("Mlin")
        y = (left[1] + left[3]) // 2
        drag = subprocess.Popen(["adb", "-s", "emulator-5554", "shell", "input", "draganddrop",
                                 str((left[0]+left[2])//2), str(y), str((mid[0]+mid[2])//2), str(y), "1800"])
        time.sleep(1.45)
        capture("01a-sliding")
        assert drag.wait(timeout=10) == 0
        find("随身的 Mlin")
        capture("02-mlin")
        tap("更多")
        find("我的电脑")
        capture("03-profile")
        tap("我的电脑")
        find("扫码连接")
        capture("03a-pair")
        # Real ZXing CaptureActivity on an actual emulator with the rear camera enabled.
        shell("settings", "put", "system", "accelerometer_rotation", "0")
        shell("settings", "put", "system", "user_rotation", "0")
        shell("pm", "grant", PACKAGE, "android.permission.CAMERA")
        tap("扫码连接")
        find("扫描 Momentum 电脑端的 App 二维码")
        time.sleep(2)
        assert "com.journeyapps.barcodescanner.CaptureActivity" in shell("dumpsys", "activity", "activities")
        capture("03b-scanner-portrait")
        sweep_positions = []
        for _ in range(9):
            y = scanner_line_y()
            if y is not None:
                sweep_positions.append(y)
            time.sleep(.16)
        assert len(sweep_positions) >= 2 and max(sweep_positions) - min(sweep_positions) >= 100, sweep_positions
        (OUT / "scanner-frame-motion.txt").write_text(
            f"PASS: native camera viewfinder green sweep moved through screen Y coordinates {sweep_positions}.\n",
            encoding="utf-8")
        shell("input", "keyevent", "BACK")
        find("扫码连接")
        capture("03c-scanner-return")
        (OUT / "scanner-orientation.txt").write_text("PASS: real camera CaptureActivity opened with portrait 1080x2340 pixels, user rotation locked portrait; Back returned to pairing sheet. Camera frame QR verified separately by camera-image fixture where supported.\n", encoding="utf-8")
        shell("input", "keyevent", "BACK")
        tap("会话")
        tap("浏览项目")
        find("示例工作区")
        edge = find("关闭项目侧栏")
        assert .74 < edge[0] / edge[2] < .9, edge
        capture("04-projects")
        shell("input", "keyevent", "BACK")
        initial = open_chat()
        capture("05-chat")
        tap("浏览项目")
        find("项目与会话")
        capture("05a-project-drawer")
        tap("关闭项目侧栏")
        assert find("android.widget.EditText") == initial
        focus_editor()
        shell("input", "text", "Momentum")
        raised = find("android.widget.EditText")
        assert raised[3] < initial[3] - 100, (raised, initial)
        find("自动")
        plus = find("添加附件")
        shield = find("会话权限，标准")
        model = find("自动")
        send = find("发送")
        assert plus[0] < shield[0] < model[0] < send[0]
        assert model[0] > (plus[0] + send[0]) / 2
        assert max(abs(sum(b[1::2]) - sum(send[1::2])) for b in (plus, shield, model)) < 24
        capture("06-keyboard")
        tap("选择模型")
        find("GPT-5")
        capture("06a-models")
        tap("GPT-5")
        choose_auto_permission("06b-permissions")
        find("GPT-5")
        assert draft_text() == "Momentum"
        assert find("android.widget.EditText")[3] < initial[3] - 100
        capture("06c-selected")
        shell("input", "keyevent", "BACK")
        time.sleep(.7)
        assert abs(find("android.widget.EditText")[3] - initial[3]) < 12
        assert not any(n.get("content-desc") == "选择模型" for n in tree().iter("node"))
        tap("浏览项目")
        tap("搜索项目")
        tap("android.widget.EditText")
        shell("input", "text", "moti")
        find("Motide")
        capture("06d-search")
        tap("结束搜索")
        tap("Momentum")
        assert draft_text() == "Momentum"
        tap("android.widget.EditText")
        find("GPT-5")
        for _ in range(5):
            shell("input", "keyevent", "ENTER")
            shell("input", "text", "draft")
        multi = find("android.widget.EditText")
        assert multi[3] - multi[1] > raised[3] - raised[1]
        capture("07-multiline")
        original = draft_text()
        assert "Momentum" in original and original.count("draft") == 5
        tap("添加附件")
        find("上传图片")
        find("上传文档")
        assert not has_label("全屏编辑"), "Full-screen draft editor must be removed"
        assert not has_label("编辑草稿"), "Full-screen draft editor must be removed"
        capture("07a-attachment-menu")
        shell("input", "keyevent", "BACK")
        assert not has_label("上传图片")
        tap("添加附件")
        tap("上传图片")
        pick_qa_image()
        find("移除 qa-image.png")
        assert draft_text() == original, "Picking an attachment must preserve the draft"
        capture("07b-attachment-picked")
        tap("移除 qa-image.png")
        time.sleep(.4)
        assert not has_label("移除 qa-image.png")
        tap("添加附件")
        tap("上传图片")
        pick_qa_image()
        find("移除 qa-image.png")
        capture("07c-attachment-ready")
        tap("发送")
        find("离线演示 · 消息仅保留在本机内存")
        find("[图片] qa-image.png")
        capture("07d-attachment-sent")
        shell("input", "keyevent", "BACK")
        time.sleep(.6)
        shell("input", "swipe", 500, 550, 500, 1800, 380)
        find("回到最新消息")
        capture("08a-latest-arrow")
        tap("回到最新消息")
        find("离线演示 · 消息仅保留在本机内存")
        capture("08-latest")
        start(1080, 440, "no")
        start(720, 320, "yes")
        capture("09b-dark-home")
        tap("更多")
        find("我的电脑")
        capture("09c-dark-profile")
        tap("我的电脑")
        find("扫码连接")
        capture("09d-dark-pair")
        shell("input", "keyevent", "BACK")
        tap("会话")
        open_chat()
        capture("09-dark-compact")
        message = find("帮我梳理一下手机聊天页的改进方案。")
        tap("浏览项目")
        edge = find("关闭项目侧栏")
        capture("09a-dark-drawer")
        shell("input", "swipe", edge[0] + 20, 640, 50, 640, 320)
        assert find("帮我梳理一下手机聊天页的改进方案。") == message
        focus_editor()
        shell("input", "text", "Momentum")
        find("会话权限，标准")
        capture("10-dark-composer")
        choose_auto_permission("10b-dark-permissions")
        shell("input", "keyevent", "BACK")
    start(1080, 440, "no")
    tmp = Path(os.environ["RUNNER_TEMP"])
    if os.environ.get("QA_SEARCH_ONLY") == "true":
        (tmp / "qa-search-interrupted").touch()
    # Supply the disposable QR payload through the debug-only scan-result entry point.
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity",
          "--es", "qaPairingUri", shlex.quote((tmp / "qa-uri").read_text()))
    tap("设备管理")
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。")
    find((tmp / "qa-check").read_text())
    capture("13a-relay-verification")
    (tmp / "qa-approve").touch()
    tap("完成")
    tap("浏览项目")
    find("项目与会话")
    find("桌面联调项目")
    assert not has_label("跨端连接检查"), "Initially collapsed folder leaked its children"
    if os.environ.get("QA_REWRITES_ONLY") == "true":
        rewrites_only(tmp)
        sys.exit(0)
    if os.environ.get("QA_COMPOSER_ONLY") == "true":
        composer_only(tmp)
        sys.exit(0)
    if os.environ.get("QA_RECOVERY_ONLY") == "true":
        tap("桌面联调项目")
        (tmp / "qa-hold-create").touch()
        tap("桌面联调项目：新建会话")
        await_marker(tmp / "qa-create-read", 1)
        find("正在加载会话…")
        (tmp / "qa-cut-relay").touch()
        wait_label("连接中断，正在自动重连…")
        (tmp / "qa-hold-create").unlink()
        focus_editor()
        shell("input", "text", "kept")
        assert draft_text() == "kept"
        capture("draft-01-interrupted")
        (tmp / "qa-hold-catalog").touch()
        (tmp / "qa-restore-relay").touch()
        wait_label("会话权限，只读（旧配置）", timeout=80)
        await_marker(tmp / "qa-create-read", 2)
        await_marker(tmp / "qa-catalog-read", 1)
        assert draft_text() == "kept"
        tap("发送")
        await_marker(tmp / "qa-draft-first", 1)
        await_marker(tmp / "qa-catalog-read", 2)
        wait_label("草稿恢复后发送成功")
        check_composer_model("QA")
        (tmp / "qa-hold-catalog").unlink()
        assert (tmp / "qa-draft-first").read_text().splitlines() == ["sent"]
        tap("选择模型")
        find("QA Beta")
        capture("draft-02-catalog-recovered")
        (OUT / "draft-recovery.txt").write_text("PASS disconnect before session.create reply, recovered draft text and permission, successful first send while directory response deferred, released new menu.")
        sys.exit(0)
    if os.environ.get("QA_CONTINUITY_ONLY") == "true":
        tap("关闭项目侧栏")
        find("展开工作卡片")
        for left, label in ((True,"请求电脑确认"),(True,"我的电脑"),(True,"我的电脑"),
                            (False,"请求电脑确认"),(False,"展开工作卡片"),(False,"项目与会话")):
            start_x, end_x = (820,190) if left else (190,820)
            shell("input", "swipe", start_x, 590, end_x, 590, 400)
            wait_label(label, timeout=15)
            if label != "项目与会话":
                assert not has_label("项目与会话"), label
        tap("关闭项目侧栏")
        find("展开工作卡片")
        assert (tmp / "qa-connections").read_text().splitlines() == ["connected"]
        quick_ms = foreground_again(pause_activity())
        find("展开工作卡片")
        tap("浏览项目")
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("会话手势检查")
        # 空闲连接收到桌面确认后，业务包序号仍连续。聚焦日志仅含测试事件名。
        deadline = time.monotonic() + 38
        while "desktop reply verified" not in shell("logcat", "-d", "-s", "MomentumLink:I"):
            if time.monotonic() >= deadline:
                raise AssertionError("Expected authenticated desktop heartbeat")
            time.sleep(.6)
        y = center("0123456789"*13)[1]
        shell("input", "swipe", 880, y, 170, y, 550)
        find("复制代码")
        capture("continuity-01-code")
        shell("input", "swipe", 180, y, 820, y, 430)
        assert not has_label("项目与会话"), "Scrolling within code opened the drawer"
        focus_editor()
        shell("input", "text", "first")
        assert draft_text() == "first"
        (tmp / "qa-defer-ack").touch()
        tap("发送")
        await_marker(tmp / "qa-first-queued", 1)
        shell("input", "keyevent", "KEYCODE_MOVE_END")
        shell("input", "text", "next")
        assert draft_text() == "firstnext", ("Edited during send", draft_text())
        capture("continuity-02-pending")
        (tmp / "qa-defer-ack").unlink()
        wait_label("电脑只收到首条消息")
        assert draft_text() == "next", ("New input lost after acknowledgement", draft_text())
        capture("continuity-03-acknowledged")
        shell("input", "swipe", 150, 960, 920, 960, 550)
        find("项目与会话")
        tap("跨端连接检查")
        assert draft_text() == "next"
        tap("浏览项目")
        tap("很长很长的历史会话标题，用于验证列表行高不会由于标题长度而变化")
        wait_label("历史正文64")
        shell("input", "swipe", 500, 700, 500, 1470, 630)
        time.sleep(.5)
        capture("continuity-04-floating")
        x,y,r,b = find("浏览项目")
        assert x < 180 and y > 30 and has_label("会话菜单") and not has_label("选择模型")
        composer_layout(False, "")
        assert (tmp / "qa-first-queued").read_text().splitlines() == ["one"]
        assert (tmp / "qa-connections").read_text().splitlines() == ["connected"]
        check_cached_return(tmp, quick_ms)
        (OUT / "continuity.txt").write_text("PASS six online swipes including both boundaries, verified desktop heartbeat, quick return, in-code horizontal scroll, IME drawer and one send on one connection. Long background separately checked for system freeze or background network restriction, no redial while stopped, retained draft and one submission.")
        sys.exit(0)

    if os.environ.get("QA_UPLOAD_ONLY") == "true":
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("已读取电脑端会话")
        local = tmp / "qa-15mb.txt"
        local.write_bytes(b"A" * (15 * 1024 * 1024))
        adb("push", str(local), "/sdcard/Download/qa-15mb.txt")
        shell("content", "call", "--uri", "content://media", "--method", "scan_file", "--arg", "/sdcard/Download/qa-15mb.txt")
        tap("添加附件")
        tap("上传文档")
        deadline = time.monotonic() + 50
        selected = roots = downloads = False
        while time.monotonic() < deadline:
            root = tree()
            if any(n.get("package") == PACKAGE and n.get("content-desc") == "移除 qa-15mb.txt" for n in root.iter("node")):
                break
            if selected:
                picker_action(root, {"Select", "Open", "Add", "Done", "OK", "SELECT", "OPEN"})
            elif picker_action(root, {"qa-15mb.txt"}):
                selected = True
            elif not roots and picker_action(root, {"Show roots", "Open navigation drawer"}):
                roots = True
            elif roots and not downloads and picker_action(root, {"Downloads"}):
                downloads = True
            time.sleep(.4)
        find("移除 qa-15mb.txt")
        capture("upload-01-selected")
        tap("发送")
        await_marker(tmp / "qa-upload-parts", 1)
        capture("upload-02-sending")
        wait_label("电脑端已收到 15 MB 文档", timeout=90)
        assert (tmp / "qa-upload-ok").read_text() == "15728640"
        positions = [int(i) for i in (tmp / "qa-upload-parts").read_text().splitlines()]
        assert positions == [i*384*1024 for i in range(1,41)], positions
        assert not (tmp / "qa-reconnected").exists()
        capture("upload-03-complete")
        (OUT / "upload.txt").write_text("PASS 15 MiB validated byte-by-byte, 40 sequential receipts, one connection.")
        sys.exit(0)

    if os.environ.get("QA_TRANSFER_ONLY") == "true":
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("打开本地文档")
        find("查看图片 qa-view.png")
        assert not (tmp / "qa-file-read").exists()
        if os.environ.get("QA_PROGRESS_ONLY") == "true":
            (tmp / "qa-run-activity").touch()
            await_marker(tmp / "qa-burst-sent", 1)
            wait_label("连续流片段 320")
            find("命令 2 条")
            find("读取 1 次")
            find("修改 1 次")
            find("4 步")
            assert not has_label("不可见的测试参数") and not has_label("不发送的底层输出")
            capture("progress-01-running")
            x,y = center("展开执行记录")
            with record_synthetic(OUT, "execution", adb):
                shell("input","tap",x,y)
                time.sleep(2.8)
            find("收起执行记录")
            capture("progress-02-detail")
            tap("收起执行记录")
            (tmp / "qa-end-activity").touch()
            wait_label("本轮任务已结束")
            find("执行记录")
            find("命令 2 条")
            assert not (tmp / "qa-reconnected").exists(), "A burst caused reconnection"
            capture("progress-03-finished")
            (tmp / "qa-fail-next").touch()
            wait_label("这次回复还没开始执行")
            find("回复未完成，请检查电脑端的模型和网络后重试。")
            assert not has_label("不发送的底层错误")
            capture("progress-04-early-failure")
            assert not (tmp / "qa-reconnected").exists()
            (OUT / "progress.txt").write_text("PASS 320 consecutive messages and four tools, duplicate done events counted once, recovered history, early failure without tools, no reconnect.")
            sys.exit(0)
        capture("transfer-01-chat")
        tap("打开本地文档")
        find("会话文档已打开")
        find("保存到手机")
        find("其他应用打开")
        verify_preview_bars(True)
        capture("transfer-02-preview")
        tap("保存到手机")
        wait_label("已保存到 下载/Momentum/qa-notes.md")
        assert not (tmp / "qa-reconnected").exists(), "A foreground download changed the connection"
        expected = "# 会话文档已打开\n\n只在点击后传输。\n".encode()
        saved_bytes = adb("exec-out","cat","/sdcard/Download/Momentum/qa-notes.md")
        assert saved_bytes == expected, ("Unexpected saved bytes",len(saved_bytes),len(expected))
        verify_preview_bars(True)
        capture("transfer-03-saved")
        tap("关闭预览")
        tap("查看图片 qa-view.png")
        find("图片预览 qa-view.png")
        verify_preview_bars(True)
        capture("transfer-04-photo")
        find("放大图片")
        # 连续点按用同一个 ADB 会话，避免主机两次启动 shell 之间的额外延迟。
        shell("input tap 530 1000; sleep 0.09; input tap 530 1000")
        double_tap = has_label("还原图片")
        if double_tap:
            tap("还原图片")
            find("放大图片")
        x, y = center("放大图片")
        with record_synthetic(OUT, "photo-zoom", adb):
            shell("input","tap",x,y)
            time.sleep(1.0)
            shell("input","swipe",700,1000,300,1000,500)
        find("还原图片")
        capture("transfer-05-zoom")
        assert (OUT / "transfer-04-photo.png").read_bytes() != (OUT / "transfer-05-zoom.png").read_bytes()
        tap("还原图片")
        find("放大图片")
        (OUT / "zoom.txt").write_text(f"Control zoom and reset OK. Double-tap recognized = {double_tap}.")
        tap("关闭预览")
        tap("测试已移除文件")
        find("文件已移除，或不在这段会话允许查看的范围内")
        assert not has_label("保存到手机")
        capture("transfer-06-gone")
        tap("关闭预览")
        reads = (tmp / "qa-file-read").read_text().splitlines()
        assert reads.count("qa-link/0") == 1 and len([x for x in reads if x.startswith("qa-png/")]) > 1, reads
        assert not (tmp / "qa-reconnected").exists()
        start(720, 320, "yes")
        tap("浏览项目")
        tap("桌面联调项目")
        tap("跨端连接检查")
        tap("查看图片 qa-view.png")
        find("图片预览 qa-view.png")
        verify_preview_bars(False)
        capture("transfer-07-dark-photo")
        # 另存为保留系统选择器。在确认保存前中断连接，验证已完成的图片副本。
        tap("另存为")
        deadline = time.monotonic()+25
        while time.monotonic() < deadline:
            if any(n.get("package","").endswith(".documentsui") and n.get("text","").upper() in {"SAVE","保存"}
                   for n in tree().iter("node")): break
            time.sleep(.3)
        else: raise AssertionError("No DocumentsUI photo save")
        (tmp / "qa-cut-relay").touch()
        await_marker(tmp / "qa-relay-cut", 1)
        time.sleep(1)
        assert picker_action(tree(), {"SAVE", "Save", "保存"})
        wait_label("已保存到手机")
        find("连接中断，正显示已下载的副本")
        assert adb("exec-out","cat","/sdcard/Download/qa-view.png") == Path("android/app/src/main/res/drawable-nodpi/launcher_brand.png").read_bytes()
        capture("transfer-08-offline-copy")
        (tmp / "qa-restore-relay").touch()
        wait_label("连接中断，正显示已下载的副本", present=False, timeout=75)
        find("图片预览 qa-view.png")
        tap("关闭预览")
        find("打开本地文档")
        (OUT / "post-transfer-recovery.txt").write_text("PASS deliberate relay disconnect while saving, all image bytes verified, reconnect kept preview, returned to chat.")
        (OUT / "transfer.txt").write_text("PASS no proactive fetch, foreground download to Downloads/Momentum with all original bytes, chunked image, zoom gesture, missing file and no reconnection.")
        sys.exit(0)

    if os.environ.get("QA_WORKSPACE_ONLY") == "true":
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("已读取电脑端会话")
        capture("workspace-01-floating")
        with measure(shell, OUT, PACKAGE, "drawer-cancel"):
            shell("input", "swipe", 160, 970, 245, 970, 320)
        wait_label("项目与会话", present=False, timeout=10)
        find("已读取电脑端会话")
        shell("input", "swipe", 860, 970, 140, 970, 510)
        find("已读取电脑端会话")
        assert not has_label("项目与会话")
        with measure(shell, OUT, PACKAGE, "drawer-open"):
            shell("input", "swipe", 160, 970, 930, 970, 530)
        find("项目与会话")
        before = find("桌面联调项目")
        shell("input", "swipe", 710, 650, 620, 650, 340)
        time.sleep(.8)
        assert find("桌面联调项目") == before, "An uncommitted drawer gesture shifted the project"
        render_metrics(OUT)
        find("已归档会话")
        assert not has_label("已归档历史") and not (tmp / "qa-archive-list").exists()
        tap("已归档会话")
        await_marker(tmp / "qa-archive-list", 1)
        find("已归档历史")
        find("恢复")
        capture("workspace-02-archive")
        assert not (tmp / "qa-archive-read").exists() and not (tmp / "qa-early-snapshot").exists()
        tap("恢复")
        tap("取消")
        assert not (tmp / "qa-restore-request").exists()
        tap("恢复")
        capture("workspace-03-confirm")
        (tmp / "qa-hold-restore").touch()
        tap("恢复并打开")
        await_marker(tmp / "qa-restore-request", 1)
        find("正在恢复会话")
        assert not (tmp / "qa-early-snapshot").exists()
        assert not (tmp / "qa-archive-read").exists()
        (tmp / "qa-hold-restore").unlink()
        wait_label("恢复后才显示的会话正文")
        assert not (tmp / "qa-early-snapshot").exists()
        assert (tmp / "qa-restore-request").read_text().splitlines() == ["restore"]
        capture("workspace-04-restored")
        tap("会话菜单")
        find("新建会话")
        find("回到首页")
        capture("workspace-05-more")
        tap("会话详情")
        find("关闭")
        details = [n.get("text","") for n in tree().iter("node") if n.get("package") == PACKAGE]
        assert any(label == "QA" or label.startswith("QA · ") for label in details), details[:8]
        assert not any("联调供应商" in label or "qa-provider" in label for label in details)
        capture("workspace-05a-details")
        shell("input", "keyevent", "BACK")
        find("恢复后才显示的会话正文")
        shell("input", "keyevent", "BACK")
        find("项目与会话")
        find("已归档历史")
        assert not has_label("恢复")
        tap("辅助项目")
        find("辅助项目会话")
        (tmp / "qa-hold-secondary").touch()
        tap("辅助项目会话")
        find("正在加载会话…")
        x, y = center("会话加载图标")
        # 内容区现在止于底栏上缘，加载图标仍须以可阅读区域为中心。
        center_y = (find("会话")[1] + 48) // 2
        assert abs(x - 540) <= 5 and abs(y - center_y) < 48, (x, y, center_y)
        capture("workspace-06-loader")
        with record_synthetic(OUT, "session-loading", adb):
            time.sleep(3.0)
        (tmp / "qa-hold-secondary").unlink()
        wait_label("辅助项目的会话内容")
        tap("浏览项目")
        find("项目与会话")
        assert find("辅助项目")[1] < find("桌面联调项目")[1]
        capture("workspace-07-current-project")
        assert (tmp / "qa-project-open-count").read_text() == "0"
        (OUT / "workspace.txt").write_text("PASS title-only archive, explicit restore before reading, project focus, chat gestures, centered loader, More and system back")
        sys.exit(0)
    if os.environ.get("QA_CONVERSATION_ONLY") == "true":
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("项目检查结果")
        find("复制代码")
        find('val x = "[原始示例](url)"')
        def rendered_reply():
            visible = " ".join(n.get("text", "") for n in tree().iter("node") if n.get("package") == PACKAGE)
            for label in ("已验证", "详细报告", "apps/server", "apps/desktop", "本地文件"):
                assert label in visible, (label, visible)
            assert "example.org" not in visible and "**" not in visible and "`apps/" not in visible
        rendered_reply()
        composer_layout(False, "")
        capture("conversation-01-reply")
        tap("添加附件")
        find("上传文档")
        capture("conversation-02-attachments")
        shell("input", "keyevent", "BACK")
        tap("会话菜单")
        tap("会话权限")
        find("当前为只读（旧配置）。切换后，无法从此菜单切回只读。")
        find("自动")
        capture("conversation-03-permissions")
        tap("完全")
        find("启用完全访问？")
        capture("conversation-04-confirm")
        cancel_full_permission(tmp)
        (tmp / "qa-single-provider").touch()
        check_composer_model("QA")
        tap("选择模型")
        tap("联调供应商")
        find("目前只有一家供应商配置了模型。可在电脑上添加后刷新。")
        capture("conversation-05-one-provider")
        (tmp / "qa-single-provider").unlink()
        tap("刷新列表")
        find("第二供应商")
        capture("conversation-06-providers")
        tap("第二供应商")
        tap("同名模型 · QA")
        await_marker(tmp / "qa-switches", 1)
        wait_label("思考强度", present=False)
        check_composer_model("同名模型 · QA")
        capture("conversation-07-selected")
        tap("选择模型")
        find("第二供应商")
        find("当前 · 第二供应商 · 同名模型 · QA")
        capture("conversation-07b-selection-menu")
        shell("input", "keyevent", "BACK")
        editing_model_bounds()
        shell("input", "keyevent", "BACK")
        composer_layout(False, "")
        tap("本地文件")
        # 系统剪贴板预览会暂时盖住左下角的按键。这里只把一次性路径贴回草稿，不发送。
        wait_clipboard_preview()
        focus_editor()
        shell("input", "keyevent", "KEYCODE_PASTE")
        assert draft_text() == "D:/demo/mobile/README.md#L42", draft_text()
        shell("input", "keyevent", "BACK")
        tap("浏览项目")
        tap("辅助项目")
        tap("辅助项目会话")
        find("辅助项目的会话内容")
        check_composer_model("QA")
        assert not has_label("同名模型 · QA")
        # 一条尚未发送的新会话，临时选择只跟随这个项目的草稿。
        tap("浏览项目")
        tap("桌面联调项目：新建会话")
        find("新会话")
        composer_layout(False, "")
        check_composer_model("QA")
        tap("选择模型")
        tap("联调供应商")
        tap("第二供应商")
        tap("同名模型 · QA")
        wait_label("思考强度", present=False)
        focus_editor()
        shell("input", "text", "pending")
        entered = draft_text()
        assert entered == "pending", ("Before navigation", entered)
        shell("input", "keyevent", "BACK")
        assert draft_text() == entered, "Closing the keyboard changed a draft"
        tap("浏览项目")
        tap("辅助项目：新建会话")
        find("新会话")
        check_composer_model("QA")
        assert draft_text() == ""
        tap("浏览项目")
        tap("桌面联调项目：新建会话")
        find("新会话")
        composer_layout(False, entered)
        capture("conversation-07a-draft")
        check_composer_model("同名模型 · QA")
        restored = draft_text()
        assert restored == entered, ("Returned to project", entered, restored)
        assert len((tmp / "qa-switches").read_text().splitlines()) == 1, "Draft wrote a session binding"
        capture("conversation-07c-draft-model")
        shell("input","keyevent","BACK")
        composer_layout(False, entered)
        tap("发送")
        await_marker(tmp / "qa-draft-sent", 1)
        wait_label("草稿首条消息已确认")
        check_composer_model("同名模型 · QA")
        assert (tmp / "qa-draft-sent").read_text() == "qa-second/QA"
        tap("浏览项目")
        tap("桌面联调项目：新建会话")
        check_composer_model("QA")
        assert draft_text() == ""
        start(720, 320, "yes")
        tap("浏览项目")
        tap("桌面联调项目")
        tap("跨端连接检查")
        find("复制代码")
        rendered_reply()
        composer_layout(False, "")
        capture("conversation-08-dark")
        check_composer_model("同名模型 · QA")
        shell("input","keyevent","BACK")
        composer_layout(False, "")
        tap("浏览项目")
        find("跨端连接检查")
        check_runner("dark")
        capture("conversation-09-dark-drawer")
        with record_synthetic(OUT, "drawer-dots-dark", adb):
            time.sleep(3.2)
        tap("关闭项目侧栏")
        tap("会话菜单")
        tap("会话权限")
        find("当前为只读（旧配置）。切换后，无法从此菜单切回只读。")
        find("自动")
        capture("conversation-10-dark-permissions")
        shell("input", "keyevent", "BACK")
        wait_label("添加附件")
        tap("复制代码")
        wait_clipboard_preview()
        focus_editor()
        shell("input", "keyevent", "KEYCODE_PASTE")
        assert draft_text() == 'val x = "[原始示例](url)"', draft_text()
        sys.exit(0)
    if os.environ.get("QA_SEARCH_ONLY") == "true":
        # 使用一次性项目，展开多个文件夹后录制搜索过渡，关闭键盘不参与判定。
        tap("桌面联调项目")
        find("跨端连接检查")
        tap("辅助项目")
        find("辅助项目会话")
        previous_rows = check_runner("light")
        footer = find("更多")
        assert footer[1] > expected_size[1] * .8, footer
        capture("expanded")
        # The one missing project is collapsed and does not itself match the query.
        tap("搜索项目")
        tap("android.widget.EditText")
        shell("input", "text", "42")
        wait_label("重新搜索")
        assert not has_label("没有匹配的项目或会话")
        capture("partial-search")
        (tmp / "qa-search-interrupted").unlink()
        tap("重新搜索")
        wait_label("历史会话42")
        assert not has_label("重新搜索") and not has_label("历史会话41")
        capture("retried-search")
        tap("结束搜索")
        wait_label("辅助项目会话")
        assert not has_label("历史会话42")
        for scale in ("1", "4"):
            shell("settings", "put", "global", "animator_duration_scale", scale)
            x, y = center("搜索项目")
            with record_synthetic(OUT, "search-toggle-" + scale, adb):
                for _ in range(2):
                    shell("input", "tap", x, y)
                    time.sleep(.83)
                    shell("input", "tap", x, y)
                    time.sleep(.84)
            wait_label("辅助项目会话", timeout=16)
            find("搜索项目")
            assert find("更多") == footer, "Closed search retained a keyboard-sized gap"
            capture("search-closed-" + scale)
            tap("搜索项目")
            find("android.widget.EditText")
            x, y = center("结束搜索")
            with record_synthetic(OUT, "search-filter-" + scale, adb):
                shell("input", "text", "42")
                time.sleep(1.65)
                shell("input", "tap", x, y)
            wait_label("辅助项目会话", timeout=16)
            # 最终状态需要与初始相同，不依赖特定系统键盘的动画时长。
            project, child = find("辅助项目"), find("辅助项目会话")
            assert project[3] <= child[1], (project, child)
            assert find("更多") == footer, "Ending a filtered search changed the drawer height"
        capture("restored")
        shell("settings", "put", "global", "animator_duration_scale", "1")
        (tmp / "qa-task-complete").touch()
        wait_label("任务执行中", present=False)
        assert find("执行中任务") == previous_rows[1], "Ending the task moved its title"
        assert find("很长很长的历史会话标题，用于验证列表行高不会由于标题长度而变化") == previous_rows[2]
        capture("idle")
        tap("辅助项目会话的操作")
        tap("重命名")
        focus_editor()
        shell("input", "text", "newtitle")
        shell("input", "keyevent", "BACK")
        tap("保存")
        await_marker(tmp / "qa-renamed", 1)
        renamed = (tmp / "qa-renamed").read_text()
        wait_label(renamed)
        tap(renamed+"的操作")
        tap("归档")
        tap("取消")
        assert not (tmp / "qa-archive-attempts").exists()
        tap(renamed+"的操作")
        tap("归档")
        tap("确认归档")
        wait_label("重试")
        capture("archive-failure")
        (tmp / "qa-retry-archive").touch()
        tap("重试")
        wait_label(renamed, present=False)
        wait_label("暂无会话")
        assert (tmp / "qa-archive-attempts").read_text().splitlines() == ["archive", "archive"]
        tap("关闭项目侧栏")
        wait_label("展开工作卡片")
        assert find("更多")[1] > expected_size[1] * .8
        capture("search-closed-home")
        (OUT / "search.txt").write_text("PASS: retry, quick open/close and filtering at 1x and 4x, stable project / session bounds, restored drawer footer and home dock.")
        sys.exit(0)
    capture("13-paired-folders-collapsed")
    tap("搜索项目")
    tap("android.widget.EditText")
    shell("input", "text", "42")
    wait_label("历史会话42")
    assert not has_label("历史会话41")
    capture("13-search-session")
    tap("结束搜索")
    wait_label("历史会话42", present=False)
    tap("新建会话")
    find("选择一个项目")
    find("辅助项目")
    shell("input", "keyevent", "BACK")
    tap("桌面联调项目")
    find("项目与会话")  # same sidebar, no second-level screen
    find("关闭项目侧栏")
    find("执行中任务")
    check_runner("session")
    assert not has_label("已归档历史"), "Archived session leaked into list"
    for label in ("13b-list-running-frame1", "13c-list-running-frame2", "13d-list-running-frame3"):
        capture(label)
        time.sleep(.21)

    tap("辅助项目")
    find("辅助项目会话")
    find("跨端连接检查")
    assert not has_label("辅助项目已归档")
    assert (tmp / "qa-project-open-count").read_text() == "0", "Folder expansion opened a desktop window"
    capture("13e-two-folders-expanded")
    tap("桌面联调项目")
    wait_label("跨端连接检查", present=False)
    find("辅助项目会话")
    capture("13f-collapse-one-folder")
    tap("桌面联调项目")
    find("跨端连接检查")
    find("辅助项目会话")
    tap("辅助项目：新建会话")
    find("新会话")
    find("浏览项目")
    assert not has_label("项目与会话"), "Selecting new chat did not dismiss drawer"
    assert (tmp / "qa-project-open-count").read_text() == "0", "Creating a draft opened a desktop window"
    composer_layout(False, "")
    capture("13g-new-chat-direct")
    check_composer_model("QA")
    permission_button("会话权限，自动")
    shell("input", "keyevent", "BACK")
    wait_label("会话权限，自动", present=False)
    tap("浏览项目")
    find("项目与会话")
    find("跨端连接检查")
    find("辅助项目会话")
    # Keep the actual relay snapshot pending. Navigation should close the drawer immediately,
    # render the requested title and meaningful feedback, then recover from an inline error.
    (tmp / "qa-hold-secondary").touch()
    (tmp / "qa-error-secondary").touch()
    xy = center("辅助项目会话")
    observed = time.monotonic()
    shell("input", "tap", *xy)
    wait_label("正在加载会话…", timeout=10)
    loading_x, _ = center("正在加载会话…")
    assert abs(loading_x - expected_size[0] / 2) <= 6, ("Loading label not centered", loading_x)
    ui_bound_ms = round((time.monotonic() - observed)*1000)
    find("浏览项目")
    assert not has_label("项目与会话"), "Slow snapshot must not keep the drawer open"
    assert not has_label("已读取电脑端会话"), "Old conversation leaked into selected chat"
    capture("13h1-loading-selected-chat")
    (tmp / "qa-hold-secondary").unlink()
    wait_label("会话加载失败，请重试", timeout=20)
    capture("13h2-retryable-chat")
    (tmp / "qa-error-secondary").unlink()
    xy = center("重试")
    observed = time.monotonic()
    shell("input", "tap", *xy)
    find("辅助项目的会话内容")
    (OUT / "session-latency.txt").write_text(
        f"tap to loading UI (held snapshot): <= {ui_bound_ms} ms\n"
        f"retry tap to visible content: <= {round((time.monotonic()-observed)*1000)} ms\n"
        "Host observation upper bounds including ADB + accessibility dump; not time-to-frame or phone latency.\n",
        encoding="utf-8")
    assert not has_label("项目与会话"), "Selecting a chat did not directly open the main chat surface"
    assert (tmp / "qa-project-open-count").read_text() == "0", "Opening a conversation opened a desktop window"
    capture("13h-existing-chat-direct")
    choose_auto_permission("13h-permissions")
    assert (tmp / "qa-permission").read_text() == "auto-review"
    tap("浏览项目")
    find("项目与会话")
    marker = tmp / "qa-secondary-entered"
    previous = marker.read_text()
    tap("辅助项目会话")
    find("辅助项目的会话内容")
    assert marker.read_text() == previous, "Choosing the visible chat needlessly reloaded it"
    tap("会话菜单")
    tap("回到首页")
    find("展开工作卡片")
    tap("浏览项目")
    find("项目与会话")
    next_request = len(previous.splitlines()) + 1
    (tmp / "qa-hold-secondary").touch()
    tap("辅助项目会话")
    await_marker(tmp / "qa-secondary-entered", count=next_request)
    # 同一已授权连接中的第二次打开，应在电脑返回快照前就显示本会话的正文。
    find("辅助项目的会话内容")
    capture("13h4-cached-return")
    tap("浏览项目")
    tap("跨端连接检查")
    wait_label("已读取电脑端会话", timeout=20)
    (tmp / "qa-hold-secondary").unlink()
    await_marker(tmp / "qa-secondary-returned", count=next_request)
    time.sleep(.5)  # Response dispatch precedes composition.
    assert not has_label("辅助项目的会话内容"), "Late snapshot overwrote newer selected conversation"
    find("已读取电脑端会话")
    capture("13h3-newer-selection-wins")
    tap("浏览项目")
    find("项目与会话")
    active = find("执行中任务")
    (tmp / "qa-task-complete").touch()
    wait_label("任务执行中", present=False)
    assert find("执行中任务") == active, "Runner state must not shift row layout"
    capture("13i-list-idle")
    (tmp / "qa-archive-task").touch()
    wait_label("执行中任务", present=False)
    assert not has_label("已归档历史")
    capture("13j-list-archive-filtered")

    # Many sessions are in the same virtualized list, not another screen or nested scroller.
    tap("桌面联调项目")
    tap("辅助项目")
    tap("长列表项目")
    find("历史会话01")
    scroll_drawer_to("历史会话48")
    find("项目与会话")
    capture("13k-long-folder-tail")
    assert (tmp / "qa-project-open-count").read_text() == "0", "Browsing history opened a desktop window"
    scroll_drawer_to("长列表项目", downward=False)
    tap("长列表项目")
    scroll_drawer_to("桌面联调项目", downward=False)
    tap("桌面联调项目")
    find("跨端连接检查")
    tap("辅助项目")
    find("辅助项目会话")
    capture("13l-restored-folders")
    if os.environ.get("QA_SESSION_ONLY") == "true":
        # Synthetic 64-turn session; real wire limit/anchor, UI and LazyColumn.
        tap("很长很长的历史会话标题，用于验证列表行高不会由于标题长度而变化")
        wait_label("历史正文64", timeout=30)
        def swipe_to_history(label):
            header_bottom = find("浏览项目")[3]
            for _ in range(14):
                if has_label(label) and find(label)[1] >= header_bottom:
                    return
                shell("input", "swipe", 510, 550, 510, 1740, 120)
                time.sleep(.35)
            find(label)
        swipe_to_history("加载更早消息")
        prev = find("历史正文17")
        tap("加载更早消息")
        await_marker(tmp / "qa-long-expanded", count=1)
        assert (tmp / "qa-page-sizes").read_text().splitlines() == ["48", "24"], "History was re-downloaded or not retried by bytes"
        wait_label("加载更早消息", present=False)
        # The pre-load anchor should remain on screen, not jump to turn 64 or the top.
        new = find("历史正文17")
        assert abs(new[1] - prev[1]) < 160, (prev, new)
        assert not has_label("历史正文64")
        swipe_to_history("历史正文01")
        capture("13l2-paged-history")
        tap("浏览项目")
        find("项目与会话")
    tap("跨端连接检查")
    find("已读取电脑端会话")
    tap("android.widget.EditText")
    trigger = editing_model_bounds()
    tap("选择模型")
    provider_bounds = find("联调供应商")
    assert provider_bounds[1] < trigger[1], "Model popover did not open above its composer anchor"
    assert not has_label("搜索模型")
    capture("13m-model-popover")
    tap("联调供应商")
    find("供应商")
    find("第二供应商")
    capture("13n-provider-menu")
    tap("第二供应商")
    find("同名模型 · QA")
    assert not (tmp / "qa-switches").exists(), "Browsing alone switched the session"
    tap("已移除的模型")
    find("模型已移除，请重新选择")
    check_composer_model("QA")
    assert not (tmp / "qa-switches").exists()
    capture("13n1-unchanged-on-rejection")
    tap("关闭提示")
    tap("选择模型")
    tap("联调供应商")
    tap("第二供应商")
    tap("同名模型 · QA")
    await_marker(tmp / "qa-switches", 1)
    wait_label("思考强度", present=False)
    check_composer_model("同名模型 · QA")
    capture("13n2-provider-changed")
    tap("选择模型")
    tap("第二供应商")
    tap("联调供应商")
    tap("QA Beta")
    await_marker(tmp / "qa-switches", 2)
    find("QA Beta")
    assert (tmp / "qa-chosen-model").read_text() == "QA-Beta"
    assert (tmp / "qa-switches").read_text().splitlines() == ["qa-second/QA", "qa-provider/QA-Beta"]
    tap("选择模型")
    find("QA Beta")
    tap("思考强度")
    find("高")
    assert not has_label("中"), "Unsupported thinking level exposed"
    capture("13o-thinking-submenu")
    shell("input", "keyevent", "BACK")
    find("QA Beta")
    tap("思考强度")
    tap("高")
    await_marker(tmp / "qa-thinking-level", 1)
    # 先退回模型列表，再关闭面板返回原草稿。
    find("思考强度")
    assert (tmp / "qa-thinking-level").read_text() == "high"
    shell("input", "keyevent", "BACK")
    find("联调供应商")
    shell("input", "keyevent", "BACK")
    permission_button("会话权限，只读（旧配置）")
    tap("会话权限，只读（旧配置）")
    find("自动")
    capture("13p-permissions")
    tap("完全")
    find("启用完全访问？")
    cancel_full_permission(tmp)
    focus_editor()
    shell("input", "text", "hello")
    tap("发送")
    find("电脑端已收到消息")
    wait_label("这里是分段传输的长回复，手机应完整显示正文，不显示隐藏工具输出。第二段。第三段。")
    assert not has_label("隐藏内容不应出现" * 20)
    capture("14-desktop")
    permission_button("会话权限，只读（旧配置）")
    tap("会话权限，只读（旧配置）")
    find("任务执行中，结束后可修改权限")
    capture("14-locked-permission")
    shell("input", "keyevent", "BACK")
    wait_label("添加附件")
    focus_editor()
    shell("input", "text", "draft")
    assert draft_text() == "draft"
    shell("input", "keyevent", "BACK")
    (tmp / "qa-cut-relay").touch()
    wait_label("连接中断，正在自动重连…")
    find("跨端连接检查")
    find("电脑端已收到消息")
    assert draft_text() == "draft", "Draft was discarded by reconnect"
    capture("14a-same-chat-reconnecting")
    assert (tmp / "qa-relay-cut").exists()
    (tmp / "qa-restore-relay").touch()
    wait_label("断线期间的桌面任务更新", timeout=75)
    find("跨端连接检查")
    assert not has_label("连接中断，正在自动重连…")
    assert draft_text() == "draft"
    assert (tmp / "qa-send-count").read_text() == "1", "A send was replayed on reconnect"
    capture("14b-same-chat-restored")
    tap("浏览项目")
    find("项目与会话")
    find("跨端连接检查")
    find("辅助项目会话")
    find("任务执行中")
    capture("14c-running-after-reconnect")
    (tmp / "qa-send-complete").touch()
    wait_label("任务执行中", present=False)
    capture("14d-task-finished")
    # Upload a real image to the desktop fixture through the plus menu.
    tap("跨端连接检查")
    find("已读取电脑端会话")
    # The reconnected chat kept its "draft" text; clear it for an attachment-only send.
    tap("android.widget.EditText")
    shell("input", "keyevent", "KEYCODE_MOVE_END")
    for _ in range(len(draft_text())):
        shell("input", "keyevent", "KEYCODE_DEL")
    assert draft_text() == "", "Draft should be cleared before the attachment-only send"
    tap("添加附件")
    find("上传图片")
    find("上传文档")
    find("照片、截图或动图")
    find("PDF、Word、表格或文本")
    find("可多选，最多 10 个，合计 15 MB")
    capture("14e-attachment-menu")
    tap("上传图片")
    pick_qa_image()
    find("移除 qa-image.png")
    capture("14f-attachment-picked")
    tap("发送")
    wait_label("电脑端已收到图片")
    find("已发送图片 qa-image.png")
    assert (tmp / "qa-attachment").is_file(), "Desktop fixture did not receive the image attachment"
    assert int((tmp / "qa-attachment").read_text()) > 1000
    capture("14g-attachment-sent")
    (OUT / "session-recovery.txt").write_text(
        "PASS: inline independent folders, collapse/reopen, direct new/existing chat, 48-row long history scroll, "
        "no desktop window opened on folder browse; archived exclusion and live archive refresh; runner marker animated actual compositor pixels/clears without row shift; "
        "real relay process cut/restored, same conversation/expanded folders and unsent draft preserved; missed desktop snapshot recovered; no duplicate send.\n",
        encoding="utf-8")
    start(1080, 440, "yes")
    tap("浏览项目")
    find("桌面联调项目")
    capture("15-reconnected")
    (tmp / "qa-send-complete").unlink()
    tap("桌面联调项目")
    find("跨端连接检查")
    find("任务执行中")
    assert not has_label("已归档历史")
    assert not has_label("执行中任务")
    tap("辅助项目")
    find("辅助项目会话")
    assert not has_label("辅助项目已归档")
    capture("15b-dark-inline-folders")
    (tmp / "qa-revoke").touch()
    find("配对已失效，请重新扫码")
    capture("15a-revoked")
    shell("am", "start", "-W", "-a", "android.settings.APPLICATION_DETAILS_SETTINGS", "-d", "package:" + PACKAGE)
    time.sleep(2)
    capture("16-app-icon")
except Exception:
    state = Path(os.environ["RUNNER_TEMP"])
    if (state / "qa-stream-reads").exists():
        (OUT / "stream-state.txt").write_text((state / "qa-stream-reads").read_text() +
            "reconnected=" + str((state / "qa-reconnected").exists()))
    (OUT / "task-state.txt").write_text(shell("logcat", "-d", "-s", "MomentumTasks:I"), encoding="utf-8")
    crash = shell("logcat", "-b", "crash", "-d", "-t", "220")
    (OUT / "exception-lines.txt").write_text("\n".join(line for line in crash.splitlines()
        if ("Exception" in line or "Error" in line or "FATAL" in line or "com.momentum.mobile." in line) and "://" not in line), encoding="utf-8")
    capture("failure")
    (OUT / "failure.xml").write_bytes(ET.tostring(tree(), encoding="utf-8"))
    raise

finally:
    if os.environ.get("QA_HOME_ONLY") == "true":
        try:
            events = shell("logcat", "-d", "-v", "raw", "-s", "MomentumSwipe:D").splitlines()
            records = [s for s in events if re.fullmatch(
                r"(?:home|enabled|from)=[a-z0-9-]+(?: [a-z]+=[a-z0-9-]+)+", s)]
            (OUT / "navigation.txt").write_text("\n".join(records) + "\n")
        except (OSError, subprocess.SubprocessError):
            pass
    # 不导出原始 logcat、桌面地址、配对信息或请求载荷。
    try:
        events = connection_log()
        safe = [s for s in events if re.fullmatch(
            r"desktop reply verified|ms=\d+ attempt=\d+ foreground=(?:true|false) stateMs=\d+ service=(?:true|false) "
            r"(?:visibility|opening|authenticated|closed reason=[a-z-]+|retry delayMs=\d+)", s)]
        if safe:
            (OUT / "connection-events.txt").write_text("\n".join(safe)+"\n", encoding="utf-8")
    except (OSError, subprocess.SubprocessError):
        pass
