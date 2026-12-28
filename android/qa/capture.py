"""Offline visual checks for the Momentum debug app on a disposable emulator."""
from pathlib import Path
import os
import re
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
    shell("uiautomator", "dump", "/sdcard/momentum.xml")
    return ET.fromstring(adb("exec-out", "cat", "/sdcard/momentum.xml"))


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


def tap(label, package=PACKAGE):
    x, y, right, bottom = find(label, package)
    shell("input", "tap", (x + right) // 2, (y + bottom) // 2)


def draft_text():
    fields = [n for n in tree().iter("node") if n.get("package") == PACKAGE
              and n.get("class") == "android.widget.EditText"]
    assert len(fields) == 1
    return fields[0].get("text", "")


def capture(name):
    data = adb("exec-out", "screencap", "-p")
    assert data.startswith(b"\x89PNG") and len(data) > 5000
    (OUT / (name + ".png")).write_bytes(data)
    actual = struct.unpack(">II", data[16:24])
    print("Captured", name, actual, flush=True)
    if name != "failure":
        assert actual == expected_size, (name, actual, expected_size, shell("wm", "size"))


def start(width, density, mode):
    global expected_size
    # Portrait 9:19.5 reduces to 6:13. Check the raw PNG, not just wm settings.
    expected_size = (width, width * 13 // 6)
    size = "%dx%d" % expected_size
    shell("am", "force-stop", PACKAGE)
    shell("wm", "size", size)
    shell("wm", "density", density)
    shell("cmd", "uimode", "night", mode)
    shell("am", "start", "-W", "-n", PACKAGE + "/com.momentum.mobile.MainActivity")
    find("浏览项目")


def open_chat():
    tap("浏览项目")
    find("选择项目")
    tap("Momentum")
    header = find("返回")
    message = find("帮我梳理一下手机聊天页的改进方案。")
    editor = find("android.widget.EditText")
    assert header[3] <= message[1] < message[3] <= editor[1]
    return editor


try:
    time.sleep(6)  # Let System UI finish booting before changing display metrics.
    start(1080, 440, "no")
    capture("01-home")
    left = find("项目")
    mid = find("Mlin")
    y = (left[1] + left[3]) // 2
    drag = subprocess.Popen(["adb", "-s", "emulator-5554", "shell", "input", "draganddrop",
                             str((left[0]+left[2])//2), str(y), str((mid[0]+mid[2])//2), str(y), "1800"])
    time.sleep(1.45)
    capture("01a-sliding")
    assert drag.wait(timeout=10) == 0
    find("打开示例对话")
    capture("02-mlin")
    tap("我的")
    find("我的电脑")
    capture("03-profile")
    tap("我的电脑")
    find("扫码连接")
    capture("03a-pair")
    shell("input", "keyevent", "BACK")
    tap("项目")
    tap("浏览项目")
    find("示例工作区")
    edge = find("关闭项目侧栏")
    assert .74 < edge[0] / edge[2] < .9, edge
    capture("04-projects")
    shell("input", "keyevent", "BACK")
    initial = open_chat()
    capture("05-chat")
    tap("浏览项目")
    find("选择项目")
    capture("05a-project-drawer")
    tap("关闭项目侧栏")
    assert find("android.widget.EditText") == initial
    tap("android.widget.EditText")
    shell("input", "text", "Momentum")
    raised = find("android.widget.EditText")
    assert raised[3] < initial[3] - 100, (raised, initial)
    find("自动")
    plus = find("更多操作")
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
    tap("会话权限，标准")
    find("只读")
    capture("06b-permissions")
    tap("只读")
    find("会话权限，只读")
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
    tap("更多操作")
    tap("全屏编辑")
    find("编辑草稿")
    assert draft_text() == original
    shell("input", "text", "More")
    edited = draft_text()
    assert edited == original + "More"
    capture("07a-expanded")
    tap("完成")
    find("发送")
    assert draft_text() == edited
    capture("07b-restored")
    tap("发送")
    find("离线演示 · 消息仅保留在本机内存")
    shell("input", "keyevent", "BACK")
    time.sleep(.6)
    shell("input", "swipe", 500, 550, 500, 1800, 380)
    tap("回到最新消息")
    find("离线演示 · 消息仅保留在本机内存")
    capture("08-latest")
    start(1080, 440, "no")
    shell("pm", "grant", PACKAGE, "android.permission.POST_NOTIFICATIONS")
    tap("我的")
    tap("演示任务动态")
    time.sleep(1)
    capture("10a-task-mode")
    shell("input", "keyevent", "HOME")
    time.sleep(1)
    capture("11-task-status-bar")
    shell("cmd", "statusbar", "expand-notifications")
    find("示例任务进行中", "com.android.systemui")
    capture("11-task-running")
    (OUT / "task-surface.txt").write_text(shell("logcat", "-d", "-s", "TaskSurface:I"), encoding="utf-8")
    tap("Momentum · 任务动态演示", "com.android.systemui")
    find("返回")
    find("Momentum")
    # Wait for the offline demo to replace its running notification with the completion notice.
    time.sleep(25)
    shell("cmd", "statusbar", "expand-notifications")
    find("示例任务已完成", "com.android.systemui")
    capture("12-task-completed")
    shell("cmd", "statusbar", "collapse")
    time.sleep(1)
    start(720, 320, "yes")
    open_chat()
    capture("09-dark-compact")
    message = find("帮我梳理一下手机聊天页的改进方案。")
    tap("浏览项目")
    edge = find("关闭项目侧栏")
    capture("09a-dark-drawer")
    shell("input", "swipe", edge[0] + 20, 640, 50, 640, 320)
    assert find("帮我梳理一下手机聊天页的改进方案。") == message
    tap("android.widget.EditText")
    shell("input", "text", "Momentum")
    find("会话权限，标准")
    capture("10-dark-composer")
    start(1080, 440, "no")
    tmp = Path(os.environ["RUNNER_TEMP"])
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
    find("桌面联调项目")
    capture("13-paired")
    tap("桌面联调项目")
    tap("跨端连接检查")
    find("已读取电脑端会话")
    tap("android.widget.EditText")
    shell("input", "text", "hello")
    tap("发送")
    find("电脑端已收到消息")
    capture("14-desktop")
    start(1080, 440, "no")
    tap("浏览项目")
    find("桌面联调项目")
    capture("15-reconnected")
    (tmp / "qa-revoke").touch()
    find("配对已失效，请重新扫码")
    capture("15a-revoked")
    shell("am", "start", "-W", "-a", "android.settings.APPLICATION_DETAILS_SETTINGS", "-d", "package:" + PACKAGE)
    time.sleep(2)
    capture("16-app-icon")
except Exception:
    capture("failure")
    (OUT / "failure.xml").write_bytes(ET.tostring(tree(), encoding="utf-8"))
    raise
