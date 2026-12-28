"""Decode a real disposable pairing QR through the emulator imagefile camera."""
from pathlib import Path
import os
import re
import struct
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

OUT = Path(sys.argv[1])
PEER = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
PKG = "com.momentum.mobile.debug"

def adb(*args):
    return subprocess.check_output(["adb", "-s", "emulator-5554", *map(str, args)], timeout=35)

def shell(*args):
    return adb("shell", *args).decode().strip()

def tree():
    shell("uiautomator", "dump", "/sdcard/momentum-scan.xml")
    return ET.fromstring(adb("exec-out", "cat", "/sdcard/momentum-scan.xml"))

def find(label, timeout=50):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for n in tree().iter("node"):
            if n.get("package") == PKG and label in (n.get("text"), n.get("content-desc")):
                return list(map(int, re.findall(r"\d+", n.get("bounds"))))
        time.sleep(.25)
    raise AssertionError("Missing " + label)

def tap(label):
    x,y,r,b = find(label)
    shell("input", "tap", (x+r)//2, (y+b)//2)

def capture(name):
    png = adb("exec-out", "screencap", "-p")
    (OUT / (name + ".png")).write_bytes(png)
    assert struct.unpack(">II", png[16:24]) == (1080, 2340)

try:
    shell("pm", "clear", PKG)
    shell("pm", "grant", PKG, "android.permission.CAMERA")
    shell("settings", "put", "system", "accelerometer_rotation", "0")
    shell("settings", "put", "system", "user_rotation", "0")
    shell("wm", "size", "1080x2340")
    shell("wm", "density", "440")
    shell("cmd", "uimode", "night", "no")
    shell("am", "start", "-W", "-n", PKG + "/com.momentum.mobile.MainActivity")
    tap("设备管理")
    tap("扫码连接")
    # No debug intent or injection: ZXing must decode the real QR from the camera frame.
    find("核对两端的 6 位数字，完全一致后再在电脑上确认。", 70)
    find((PEER / "qa-check").read_text())
    capture("18-camera-qr-verification")
    (PEER / "qa-approve").touch()
    find("完成")
    tap("完成")
    tap("浏览项目")
    find("桌面联调项目")
    capture("18a-camera-qr-paired")
    (OUT / "camera-decoding.txt").write_text("PASS: real camera imagefile QR decoded by ZXing, verification code matched the disposable desktop, approved, and live project list loaded; no debug URI injection.\n", encoding="utf-8")
except Exception:
    png = adb("exec-out", "screencap", "-p")
    (OUT / "18-camera-fixture-failure.png").write_bytes(png)
    (OUT / "camera-decoding.txt").write_text("FAIL: imagefile camera QR smoke did not complete. See step log and failure screenshot; core portrait scanner QA is separate.\n", encoding="utf-8")
    raise
