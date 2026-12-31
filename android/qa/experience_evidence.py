"""Small native, local-device evidence helpers; no external Python packages."""
import csv
import json
import math
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from contextlib import contextmanager

END = 2**63 - 1


def inspect_window(shell, adb, pause=time.sleep):
    """Read a fresh UI tree. Retry only inspection, not the gesture that caused the transition."""
    reason = "empty window"
    for attempt in range(4):
        path = f"/sdcard/momentum-{attempt}.xml"
        try:
            result = shell("uiautomator", "dump", path)
            if "dumped to" in result.lower():
                root = ET.fromstring(adb("exec-out", "cat", path))
                if len(root):
                    return root
                reason = "empty window"
            else:
                reason = "window not ready"
        except (ET.ParseError, subprocess.TimeoutExpired, subprocess.CalledProcessError) as error:
            # Activity 切换期间 UiAutomation 偶尔拒绝连接。失败时不解析旧窗口或记录界面内容。
            reason = type(error).__name__
        if attempt < 3:
            pause(.4)
    raise AssertionError(f"Cannot inspect current UI tree: {reason}")


def parse_frames(raw, stages=None):
    """Read only PROFILEDATA tables, using column names across Android versions."""
    rows, seen = [], set()
    # 某些软件模拟器的弹窗把未填充的 GPU 时间戳留成随机大整数。
    # 用系统报告的本次启动时长识别不可能的未来记录，保留真正耗时的慢帧。
    clocks = re.search(r"Uptime:\s*(\d+)\s+Realtime:\s*(\d+)", raw)
    latest = (max(map(int, clocks.groups())) + 2000) * 1_000_000 if clocks else END
    inside, header, dropped, duplicates = False, None, 0, 0
    for line in raw.splitlines():
        line = line.strip()
        if line == "---PROFILEDATA---":
            inside, header = not inside, None
            continue
        if not inside or not line:
            continue
        values = next(csv.reader([line]))
        if values[0] == "Flags":
            header = values
            continue
        if not header:
            continue
        record = dict(zip(header, values))
        try:
            start = int(record["IntendedVsync"])
            end = int(record["FrameCompleted"])
            if int(record["Flags"]) != 0 or not 0 < start < end < min(END, latest):
                dropped += 1
                continue
            if (start, end) in seen:
                duplicates += 1
                continue
            seen.add((start, end))
            try:
                deadline = int(record.get("FrameDeadline", "0"))
            except ValueError:
                deadline = 0
            rows.append(((end-start)/1e6, end > deadline if start < deadline < END else None))
            if stages is not None:
                for name, left, right in (
                    ("dispatch", "IntendedVsync", "HandleInputStart"),
                    ("app", "HandleInputStart", "SyncQueued"),
                    ("draw", "DrawStart", "SyncQueued"),
                    ("sync_wait", "SyncQueued", "SyncStart"),
                    ("gpu_completion", "IssueDrawCommandsStart", "GpuCompleted"),
                ):
                    try:
                        a, b = int(record[left]), int(record[right])
                    except (KeyError, ValueError):
                        continue
                    if start <= a <= b <= end:
                        stages.setdefault(name, []).append((b - a) / 1e6)
        except (ValueError, KeyError):
            dropped += 1
    return rows, dropped, duplicates


def summarize(rows, dropped, duplicates):
    timings = sorted(d for d, _ in rows)
    def pct(p):
        return round(timings[math.ceil(p*len(timings))-1], 3) if timings else None
    deadlines = [m for _, m in rows if m is not None]
    return {"valid_frames":len(rows), "invalid_rows":dropped, "duplicate_rows":duplicates,
            "p50_ms":pct(.5), "p95_ms":pct(.95), "max_ms":pct(1),
            "deadline_eligible":len(deadlines), "missed_deadlines":sum(deadlines) if deadlines else None,
            "more_than_16_67ms":sum(d>1000/60 for d in timings),
            "more_than_33_33ms":sum(d>1000/30 for d in timings),
            "low_sample_warning":len(rows) < 20}


def capture_metrics(raw):
    stages = {}
    result = summarize(*parse_frames(raw, stages))
    result["stages"] = {}
    for name, durations in stages.items():
        ordered = sorted(durations)
        result["stages"][name] = {
            "n": len(ordered),
            "p50_ms": round(ordered[math.ceil(len(ordered)*.5)-1], 3),
            "p95_ms": round(ordered[math.ceil(len(ordered)*.95)-1], 3),
        }
    return result


@contextmanager
def measure(shell, out, package, name):
    folder = out/"motion"
    folder.mkdir(exist_ok=True)
    meta = folder/"device.json"
    if not meta.exists():
        meta.write_text(json.dumps({
            "source":"disposable emulator, SwiftShader, debug APK; not a phone FPS benchmark",
            "api":shell("getprop","ro.build.version.sdk"), "model":shell("getprop","ro.product.model"),
            "size":shell("wm","size"), "density":shell("wm","density"),
            "animator_scale":shell("settings","get","global","animator_duration_scale"),
            "method":"reset gfxinfo, one gesture, allow 0.8s to settle, collect app window frame timings; no recorder active"
        }, ensure_ascii=False, indent=2), encoding="utf-8")
    shell("dumpsys","gfxinfo",package,"reset")
    yield
    time.sleep(.8)
    raw = shell("dumpsys","gfxinfo",package,"framestats")
    (folder/f"{name}.txt").write_text(raw, encoding="utf-8")
    result = capture_metrics(raw)
    (folder/f"{name}.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    if not result["valid_frames"]:
        raise AssertionError(f"No valid app frames recorded for {name}; raw output saved, not a performance pass")


def render_metrics(out):
    folder = out/"motion"
    rows = ["|Scenario|Valid frames|P50 ms|P95 ms|Deadline misses / eligible|", "|---|---:|---:|---:|---:|"]
    breakdown = []
    for f in sorted(folder.glob("*.json")):
        if f.stem == "device": continue
        s = json.loads(f.read_text(encoding="utf-8"))
        note = " (n<20)" if s["low_sample_warning"] else ""
        deadlines = f"{s['missed_deadlines']} / {s['deadline_eligible']}" if s["deadline_eligible"] else "not reported"
        rows.append(f"|{f.stem}{note}|{s['valid_frames']}|{s['p50_ms']}|{s['p95_ms']}|{deadlines}|")
        for name, stage in s.get("stages", {}).items():
            breakdown.append(f"|{f.stem}|{name}|{stage['n']}|{stage['p50_ms']}|{stage['p95_ms']}|")
    if breakdown:
        rows += ["", "Window frame stages overlap. Do not add their percentiles.",
                 "|Scenario|Stage|Valid samples|P50 ms|P95 ms|", "|---|---|---:|---:|---:|", *breakdown]
    (folder/"summary.md").write_text("\n".join(rows)+"\n", encoding="utf-8")


@contextmanager
def record_synthetic(out, name, adb):
    """Replay only disposable fixture screens, never pairing or user data. Wait for MP4 finalization."""
    folder = out/"motion"
    folder.mkdir(exist_ok=True)
    remote = f"/sdcard/{name}.mp4"
    cmd = ["adb","-s","emulator-5554","shell","screenrecord","--time-limit","5",
           "--size","480x1040","--bit-rate","1800000",remote]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        # Wait until recorder actually opened its destination. Never record or ingest private screens.
        deadline = time.monotonic()+3
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError("screenrecord exited before gesture")
            if adb("shell",f"if [ -f {remote} ]; then echo ready; fi").strip()==b"ready":
                break
            time.sleep(.1)
        else: raise TimeoutError("screenrecord did not open capture file")
        time.sleep(.25)
        yield
        _,err = proc.communicate(timeout=12)
        if proc.returncode: raise RuntimeError(err.decode(errors="replace")[-400:])
        data = adb("exec-out","cat",remote)
        if data[4:8] != b"ftyp" or len(data)<1024 or b"moov" not in data: raise AssertionError("Incomplete MP4")
        (folder/f"{name}.mp4").write_bytes(data)
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)
