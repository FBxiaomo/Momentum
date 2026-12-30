"""Decode a disposable QR via the emulator imagefile camera; optional focused dark menu QA."""
from pathlib import Path
import os
import re
import shlex
import struct
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

OUT = Path(sys.argv[1])
PEER = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
PKG = "com.momentum.mobile.debug"
SPECIAL = os.environ.get("QA_CAMERA_ONLY", "").lower() == "true"
expected = (1080, 2340)

def adb(*args):
    return subprocess.check_output(["adb", "-s", "emulator-5554", *map(str, args)], timeout=35)

def shell(*args):
    return adb("shell", *args).decode().strip()

def tree():
    shell("uiautomator", "dump", "/sdcard/momentum-scan.xml")
    return ET.fromstring(adb("exec-out", "cat", "/sdcard/momentum-scan.xml"))

def bounds(node):
    return list(map(int, re.findall(r"\d+", node.get("bounds"))))

def tap_bounds(rect):
    x,y,r,b = rect
    shell("input", "tap", (x+r)//2, (y+b)//2)

def wait_system_ui(root):
    # A fresh emulator may briefly ANR in Android's own System UI; never dismiss app ANRs.
    nodes = list(root.iter("node"))
    if any(n.get("text") == "System UI isn't responding" for n in nodes):
        wait = next((n for n in nodes if n.get("text") == "Wait"), None)
        if wait is not None:
            tap_bounds(bounds(wait))
            time.sleep(3)
            return True
    return False

def find(label, timeout=50):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            root = tree()
        except (subprocess.SubprocessError, ET.ParseError):
            time.sleep(.5)
            continue
        if wait_system_ui(root):
            continue
        for n in root.iter("node"):
            if n.get("package") == PKG and (label in (n.get("text"), n.get("content-desc"), n.get("class")) or label in n.get("text", "").splitlines()):
                return bounds(n)
        time.sleep(.25)
    raise AssertionError("Missing " + label)

def has_label(label):
    return any(label in (n.get("text"), n.get("content-desc")) or label in n.get("text","").splitlines()
               for n in tree().iter("node") if n.get("package") == PKG)

def tap(label):
    tap_bounds(find(label))

def capture(name):
    png = adb("exec-out", "screencap", "-p")
    (OUT / (name + ".png")).write_bytes(png)
    assert struct.unpack(">II", png[16:24]) == expected

def reset():
    shell("pm", "clear", PKG)
    shell("pm", "grant", PKG, "android.permission.CAMERA")
    shell("settings", "put", "system", "accelerometer_rotation", "0")
    shell("settings", "put", "system", "user_rotation", "0")
    shell("wm", "size", "1080x2340")
    shell("wm", "density", "440")
    shell("cmd", "uimode", "night", "no")
    shell("am", "start", "-W", "-n", PKG + "/com.momentum.mobile.MainActivity")
    find("设备管理", 60)

def verify_pair(prefix):
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。", 70)
    find((PEER / "qa-check").read_text())
    capture(prefix + "-verification")
    (PEER / "qa-approve").touch()
    find("完成")
    tap("完成")
    tap("浏览项目")
    find("桌面联调项目")
    capture(prefix + "-paired")

def dark_menu():
    global expected
    # Same APK, same authorized desktop, compact logical screen, actual Android dark mode.
    shell("am", "force-stop", PKG)
    expected = (720, 1560)
    shell("wm", "size", "720x1560")
    shell("wm", "density", "320")
    shell("cmd", "uimode", "night", "yes")
    shell("am", "start", "-W", "-n", PKG + "/com.momentum.mobile.MainActivity")
    tap("浏览项目")
    tap("桌面联调项目")
    tap("跨端连接检查")
    find("已读取电脑端会话")
    tap("android.widget.EditText")
    # 模型按钮在键盘关闭时也可使用。等编辑器得到焦点，避免模拟按键早于窗口切换。
    find("android.widget.EditText")
    shell("input", "text", "draft")
    find("draft")
    trigger = find("选择模型")
    tap("选择模型")
    provider = find("联调供应商")
    assert provider[1] < trigger[1], (provider, trigger)
    capture("19-dark-model-popover")
    assert not has_label("搜索模型")
    # Scroll the actual model list between the fixed provider header and thinking entry.
    header = find("联调供应商")
    thinking = find("思考强度")
    x = (header[0] + header[2]) // 2
    # 顶部供应商和底部思考强度是固定行。触点须落在二者之间的真实滚动区内。
    band = thinking[1] - header[3]
    assert band > 140, (header, thinking)
    near_top, near_bottom = header[3] + band//5, thinking[1] - band//5
    for _ in range(5):
        if has_label("QA 6"):
            break
        shell("input", "swipe", x, near_bottom, x, near_top, 400)
    find("QA 6")
    capture("19a-dark-model-scroll")
    for _ in range(4):
        if has_label("QA Beta"):
            break
        shell("input", "swipe", x, near_top, x, near_bottom, 400)
    tap("QA Beta")
    find("QA Beta")
    find("选择模型")
    assert (PEER / "qa-chosen-model").read_text() == "QA-Beta"
    tap("选择模型")
    find("QA Beta")
    tap("思考强度")
    find("高")
    assert not has_label("中")
    capture("19b-dark-thinking-submenu")
    tap("高")
    find("思考强度")
    assert (PEER / "qa-thinking-level").read_text() == "high"
    capture("19c-dark-thinking-selected")
    # Tap outside (blank conversation area), not the upper back/nav controls.
    shell("input", "tap", 30, 300)
    find("选择模型")
    assert not has_label("思考强度"), "Outside dismissal left model menu showing"
    fields = [n for n in tree().iter("node") if n.get("package") == PKG and n.get("class") == "android.widget.EditText"]
    assert len(fields) == 1 and fields[0].get("text") == "draft", "Draft/IME did not restore"
    capture("19d-dark-menu-dismissed")
    (OUT / "dark-model-menu.txt").write_text(
        "PASS: native dark compact (720x1560) model popover above composer, no search field, scrollable full model list, real two-option thinking submenu, actual selected high, outside dismissal and unchanged draft.\n",
        encoding="utf-8")

optical_ok = False
try:
    time.sleep(8)
    reset()
    tap("设备管理")
    tap("扫码连接")
    # No debug intent or injection: ZXing must decode actual QR camera pixels.
    verify_pair("18-camera-qr")
    optical_ok = True
    (OUT / "camera-decoding.txt").write_text("PASS: real camera imagefile QR decoded by ZXing, code matched desktop, approved, and live project list loaded; no debug URI injection.\n", encoding="utf-8")
except Exception as error:
    try:
        png = adb("exec-out", "screencap", "-p")
        (OUT / "18-camera-fixture-failure.png").write_bytes(png)
    except subprocess.SubprocessError:
        pass
    (OUT / "camera-decoding.txt").write_text(
        f"FAIL: imagefile camera QR smoke did not complete ({type(error).__name__}). See logs; core portrait scanner is separate.\n", encoding="utf-8")
    print("Optical camera test failed:", error, flush=True)
    if not SPECIAL:
        raise
    # Independent visual QA still uses actual transport pairing, but explicitly
    # bypasses optical decoding via the already-existing debug fixture entry.
    (PEER / "qa-approve").unlink(missing_ok=True)
    (PEER / "qa-check").unlink(missing_ok=True)
    shell("am", "force-stop", PKG)
    reset()
    shell("am", "start", "-W", "-n", PKG + "/com.momentum.mobile.MainActivity",
          "--es", "qaPairingUri", shlex.quote((PEER / "qa-uri").read_text()))
    tap("设备管理")
    verify_pair("18b-debug-pair-fallback")

if SPECIAL:
    try:
        dark_menu()
    except Exception:
        (OUT / "19-dark-menu-failure.png").write_bytes(adb("exec-out", "screencap", "-p"))
        (OUT / "dark-model-menu.txt").write_text("FAIL: focused dark menu test did not finish.\n", encoding="utf-8")
        raise
if not optical_ok:
    raise SystemExit("Optical QR not verified; check independently captured dark-menu results.")
