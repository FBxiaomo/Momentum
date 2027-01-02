"""在隔离 AVD 上操作正常安装包，通过真正的桌面配对服务与临时中继验证事件。"""
from contextlib import contextmanager
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

out=Path(sys.argv[1])
tmp=Path(os.environ["RUNNER_TEMP"])
app="com.momentum.mobile.flutterdev"
activity=app+"/com.momentum.mobile.MainActivity"
checks=[]
supplemental_failures=[]
stage="launch"
allow_capture=False

def adb(*args,timeout=32,check=True):
    return subprocess.run(["adb",*map(str,args)],check=check,stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT,timeout=timeout).stdout

def shell(*args,**opts):
    return adb("shell",*args,**opts).decode(errors="replace").strip()

def verify(label):
    checks.append(label)
    print("PASS",label,flush=True)
    (out/"checks.json").write_text(json.dumps(checks,ensure_ascii=False,indent=2),encoding='utf8')

def shot(label):
    assert allow_capture
    time.sleep(.46)
    data=adb("exec-out","screencap","-p")
    assert data.startswith(b"\x89PNG") and len(data)>6500
    (out/(label+".png")).write_bytes(data)

def marker(name,timeout=30):
    p=tmp/("qa-"+name)
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        if p.is_file() and p.stat().st_size: return p
        time.sleep(.12)
    raise AssertionError("Missing desktop receipt: "+name)

def tree():
    # 一次性模拟器上的视图树不进入附件，尤其不保留配对码。
    p="/sdcard/phone-tree.xml"
    for _ in range(4):
        result=shell("uiautomator","dump",p,check=False)
        if "dumped to" in result:
            try:
                return list(ET.fromstring(adb("exec-out","cat",p)).iter("node"))
            except ET.ParseError:
                pass
        time.sleep(.4)
    raise AssertionError("UI tree unavailable in "+stage)

def label(n):
    return "\n".join(s for s in (n.get("text",""),n.get("content-desc","")) if s)

def bounds(n):
    a=list(map(int,re.findall(r'-?\d+',n.get("bounds",""))))
    if len(a)!=4: return [0,0,0,0]
    return a

def locate(key,timeout=18,system=False,contains=False,absent=False,last=False):
    deadline=time.monotonic()+timeout
    while True:
        hits=[]
        for n in tree():
            if not system and n.get('package')!=app: continue
            value=label(n)
            if key==n.get('class') or key in value.splitlines() or (contains and key in value):
                x,y,r,b=bounds(n)
                if x<r and y<b: hits.append((x,y,r,b))
        if absent and not hits:return None
        if hits and not absent:return hits[-1 if last else 0]
        if time.monotonic()>=deadline:break
        time.sleep(.3)
    raise AssertionError(stage+" / missing expected UI node: "+key)

def point(x,y,delay=.5):
    shell("input","swipe",round(x),round(y),round(x),round(y),86)
    time.sleep(delay)

def profile_drag(name, x1, y1, x2, y2):
    """Read only the app's SurfaceFlinger histogram, without a concurrent screen recording."""
    clock=lambda:float(shell("cat","/proc/uptime").split()[0])
    sf=lambda *opts:shell("dumpsys","SurfaceFlinger","--timestats",*opts)
    time.sleep(.55)
    sf("-clear","-enable")
    proc=subprocess.Popen(["adb","shell","input","swipe",*map(str,(x1,y1,x2,y2,5550))],
                          stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    try:
        time.sleep(.82)
        sf("-clear","-enable")
        begin=clock()
        time.sleep(4.08)
        assert proc.poll() is None, "Gesture ended during measurement"
        end=clock()
        raw=sf("-dump")
        proc.communicate(timeout=12)
        assert proc.returncode==0
    finally:
        sf("-disable")
        if proc.poll() is None:proc.terminate()
    samples=[]
    for block in re.split(r'(?m)^\s*layerName\s*=\s*',raw)[1:]:
        layer=block.splitlines()[0]
        if app not in layer: continue
        hist=re.search(r'(?i)present2present\s+(?:histogram|hist)(?: is as below)?\s*(?:=|:)?\s*([^\n]+)',block)
        if not hist:continue
        values={int(ms):int(n) for ms,n in re.findall(r'(\d+)ms\s*[:=]\s*(\d+)',hist[1]) if int(n)}
        dt=sorted(ms for ms,n in values.items() for _ in range(n))
        if len(dt)<4:continue
        def quantile(p):return dt[math.ceil(p*len(dt))-1]
        samples.append({"layer":layer,"intervals":len(dt),"buckets_ms":values,
                        "p50_ms":quantile(.5),"p95_ms":quantile(.95),
                        "over_33ms":sum(x>33.5 for x in dt),"period_ms":round((end-begin)*1000)})
    assert samples,"No SurfaceFlinger frame data for "+name
    result=max(samples,key=lambda row:row["intervals"])
    mem=shell("dumpsys","meminfo",app)
    pss=re.search(r'TOTAL PSS:\s*([\d,]+)',mem)
    if pss:result['pss_kib']=int(pss[1].replace(',',''))
    print("PERF",name,result["intervals"],result["p95_ms"],flush=True)
    (out/("frames-"+name+".json")).write_text(json.dumps(result,indent=2),encoding='utf8')
    time.sleep(.8)

def reading_anchor():
    visible={label(n):bounds(n)[1] for n in tree() if n.get("package")==app
             and re.search("历史正文[0-9]+",label(n)) and 225<bounds(n)[1]<1070}
    assert len(visible)>=3,"Need visible historical rows"
    return visible

def tap(key,**opts):
    x,y,r,b=locate(key,**opts)
    point((x+r)/2,(y+b)/2)

def pick_pairing_picture():
    """DocumentsUI sometimes opens an empty Recents view before the scan completes."""
    deadline=time.monotonic()+50
    roots=images=pictures=selected=False
    packages=set()
    seen=set()
    while time.monotonic()<deadline:
        if (tmp/"qa-check").exists():return
        nodes=tree()
        packages.update(n.get("package","") for n in nodes)
        choices={}
        for n in nodes:
            if not n.get("package","").endswith(".documentsui"):continue
            for name in label(n).splitlines():
                key=name.split(", ",1)[0].strip().casefold()
                x,y,r,b=bounds(n)
                if key and x<r and y<b:
                    choices[key]=((x+r)//2,(y+b)//2)
                    if re.fullmatch(r"[a-z. ]{1,32}",key):seen.add(key)
        def pick(*labels):
            for key in labels:
                if key in choices:
                    print("Picker action",key,flush=True)
                    point(*choices[key])
                    return True
            return False
        if selected:
            if any(n.get("package")==app for n in nodes):return
            pick("select","open","add","done","ok")
        elif pick("link.png","link"):
            selected=True
        elif not pictures and pick("pictures"):
            pictures=True
        elif not roots and pick("show roots","open navigation drawer"):
            roots=True
        elif roots and not images and pick("images"):
            images=True
        else:
            time.sleep(.45)
    print("Picker diagnostics",sorted(packages),sorted(seen),flush=True)
    raise AssertionError("Pairing image not selected")

def back():
    shell("input","keyevent","BACK")
    time.sleep(.72)

def type_word(word):
    shell("input","text",word)
    time.sleep(.65)

def home():
    locate("Momentum")
    locate("浏览项目")
    assert not any("海风旅行手记" in label(n) or "沿海步道地图" in label(n) for n in tree())
    assert (tmp/"qa-project-open-count").read_text()=="0"

def choose_switch(key):
    for i in range(3):
        nodes=tree()
        names=[bounds(n) for n in nodes if n.get('package')==app and key+"开关" in label(n)]
        if names:
            x,y,r,b=names[0]
            if 145<y<b<1330:
                point((x+r)/2,(y+b)/2)
                return
        shell('input','swipe',222,1125,222,610,490)
        time.sleep(.53)
    raise AssertionError("Unreachable switch "+key)

def check_notice():
    # A running Chronometer invalidates System UI once a second. UIAutomator's
    # idle-only dump can time out even though the notification is fully drawn.
    shell('cmd','statusbar','expand-notifications')
    time.sleep(1.7)
    try:
        shot("10-notification")
        # This disposable emulator has no personal profile. Keep the dump in
        # memory and check only the current package's foreground notification.
        dump=shell('dumpsys','notification','--noredact','--package',app)
        rows=[record for record in re.split(r'(?=NotificationRecord\()',dump)
              if 'pkg='+app in record.split('\n',1)[0] and 'id=411' in record.split('\n',1)[0]]
        if not rows:
            keys=shell('cmd','notification','list').splitlines()
            for key in keys:
                if '|'+app+'|411|' in key and re.fullmatch(r'[a-zA-Z0-9_\.|:-]+',key):
                    rows.append(shell('cmd','notification','get',"'"+key+"'"))
        assert rows,"No foreground notice for the development application"
        # Discard unrelated records and service diagnostics.
        row=max(rows,key=lambda text:sum(s in text for s in ['电脑正在处理','项执行中','查看会话','停止提醒']))
        assert '电脑正在处理' in row,"Wrong notification state"
        assert '项执行中' in row,"Missing active task count"
        assert all(s in row for s in ('6 步','1 步失败','写入或编辑文件')),"Missing sanitized execution data"
        if int(shell('getprop','ro.build.version.sdk')) >= 36:
            assert 'ProgressStyle' in row,"Android 16 notification should use native progress style"
        assert all(name in row for name in ['查看会话','停止提醒']),"Missing task actions"
        assert not any(term in row for term in ['桌面联调项目','执行中任务','休息点','散步路线','hello'])
        verify("system task notification shows task counts and distinct actions without private text")
        verify("B4 通知只包含公开步骤类别、六步摘要和失败数，Android 16 使用系统进度样式")
    finally:
        shell('cmd','statusbar','collapse')
        time.sleep(.85)

def check_waiting_notice():
    def wait_for(title, number, action):
        deadline=time.monotonic()+34
        while time.monotonic()<deadline:
            data=shell('dumpsys','notification','--noredact','--package',app)
            for row in re.split(r'(?=NotificationRecord\()',data):
                header=row.split('\n',1)[0]
                if 'pkg='+app not in header or 'id='+str(number) not in header:continue
                if title not in row or action not in row:continue
                assert not any(text in row for text in ['桌面联调项目','执行中任务','休息点','散步路线'])
                return
            time.sleep(.85)
        raise AssertionError("Task transition unavailable: "+title)
    pending=tmp/'qa-task-waiting'
    pending.touch()
    try:
        wait_for("需要你确认",412,"去确认")
        shell('cmd','statusbar','expand-notifications')
        time.sleep(1.3)
        shot("19-waiting")
    finally:
        shell('cmd','statusbar','collapse')
        pending.unlink(missing_ok=True)
    wait_for("电脑正在处理",411,"停止提醒")
    verify("B4 任务从执行转为待确认再恢复，提醒操作和摘要随状态切换")

def supplemental(key,action):
    try:
        action()
    except Exception as exc:
        print("SUPPLEMENTAL FAILURE",key,type(exc).__name__,str(exc)[:125],flush=True)
        supplemental_failures.append(key)
        shot("failure-"+key)

def launch():
    shell("am","start","-W","-n",activity,timeout=45)
    time.sleep(1.15)

@contextmanager
def recording(name):
    assert allow_capture
    path="/sdcard/"+name+".mp4"
    process=subprocess.Popen(["adb","shell","screenrecord","--bit-rate","8500000","--time-limit","120",path],
                             stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    try:
        time.sleep(1.1)
        assert process.poll() is None
        yield
    finally:
        shell("pkill","-2","screenrecord",check=False)
        process.communicate(timeout=22)
        adb("pull",path,out/(name+".mp4"))
        assert (out/(name+".mp4")).stat().st_size>22000

def scenario():
    global stage,allow_capture
    assert (out/"storage.txt").read_text().strip()=="B4_STORAGE_OK"
    verify("B4 隔离设备测试通过密文、配对隔离、待核对标志、容量上限、损坏文件和撤权清理检查")
    launch()
    locate("扫描二维码")
    verify("fresh install has no example sessions")
    allow_capture=True
    shot("01-connect")
    allow_capture=False
    stage="pair"
    tap("从图片识别")
    # 使用系统文件选择器，应用没有传配对参数的调试入口。
    pick_pairing_picture()
    shell("rm","-f","/sdcard/Pictures/link.png")
    stage="verify"
    code=marker("check",25).read_text().strip()
    assert re.fullmatch(r"\d{6}",code)
    matching=False
    for _ in range(6):
        if any(code in label(n) and n.get("package")==app for n in tree()):
            matching=True
            break
    assert matching,"Verification digits do not match"
    (tmp/"qa-approve").touch()
    marker("connections")
    locate("跨端连接检查",contains=True,timeout=35)
    home()
    allow_capture=True
    verify("gallery QR decoded, desktop code matched, approval and authenticated WSS connection completed")
    shot("02-projects")
    stage="navigation"
    with recording("navigation"):
        for x in (360,570,150):
            point(x,1426,.95)
        shell("input","swipe",148,1426,566,1426,920)
        time.sleep(.65)
        shell("input","swipe",566,1426,148,1426,890)
        time.sleep(1.35)
    home()
    verify("bottom navigation tap, drag and return")
    stage="navigation-profile"
    profile_drag("navigation-1",150,1426,570,1426)
    locate("任务动态")
    profile_drag("navigation-2",570,1426,150,1426)
    home()
    verify("continuous navigation gestures measured without an active recorder")
    stage="sessions"
    tap("浏览项目")
    before=locate("桌面联调项目",contains=True)
    x,y,r,b=before
    with recording("projects"):
        for gap in (.6,.4,.09,.085,.8):
            point((x+r)//2,(y+b)//2,gap)
        time.sleep(.7)
    locate("跨端连接检查",contains=True)
    after=locate("桌面联调项目",contains=True)
    assert abs(after[1]-before[1])<=2, "Expanded project header moved"
    verify("five alternating taps leave the project open with its header anchored")
    shot("03-sessions")
    tap("跨端连接检查",contains=True)
    locate("已读取电脑端会话",contains=True,timeout=35)
    shot("04-conversation")
    verify("project expansion and desktop history")
    tap("更多操作")
    locate("上下文占用",contains=True)
    locate("暂未上报",contains=True)
    shot("05-empty")
    (tmp/"qa-context").touch()
    locate("37.5%",contains=True)
    locate("48,000",contains=True)
    locate("128,000",contains=True)
    locate("80,000",contains=True)
    shot("05-context")
    verify("context panel distinguishes missing data from 48000 of 128000 reported by the desktop")
    tap("关闭")
    stage="edit"
    tap("android.widget.EditText")
    time.sleep(1)
    type_word("hello")
    locate("hello",contains=True)
    locate("模型与思考强度",contains=True)
    shot("06-editor")
    back()
    tap("返回")
    tap("辅助项目会话",contains=True)
    locate("辅助项目的会话内容",contains=True)
    assert not any("hello" in label(n) for n in tree() if n.get('package')==app)
    tap("返回")
    tap("跨端连接检查",contains=True,last=True)
    locate("已读取电脑端会话",contains=True)
    locate("hello",contains=True)
    verify("draft isolated across project switch and restored")
    stage="draft-restart"
    shell("input","keyevent","KEYCODE_HOME")
    time.sleep(1.6)
    shell("am","force-stop",app)
    launch()
    locate("跨端连接检查",contains=True,timeout=35)
    locate("本机草稿",contains=True)
    tap("跨端连接检查",contains=True)
    locate("已读取电脑端会话",contains=True)
    locate("hello",contains=True)
    shot("16-draft")
    assert not (tmp/"qa-send-attempts").exists()
    verify("B4 普通会话文字在进程重启后恢复，打开草稿未触发发送")
    stage="model"
    tap("android.widget.EditText")
    time.sleep(.94)
    tap("模型与思考强度",contains=True)
    locate("思考强度",contains=True)
    shot("07-slider")
    stage="effort-profile"
    l,t,r,b=locate("思考强度",contains=True,last=True)
    y=(t+b)//2
    # 初始档位为中，分别从最高与极高按下，回到中再释放，不触发变更。
    for i,margin in enumerate((51,116)):
        profile_drag("effort-"+str(i+1),r-margin,y,l+48+(r-l-96)//4,y)
    assert not (tmp/"qa-slider-commits").exists()
    verify("dragging back to the selected reasoning level does not write settings")
    stage="model"
    with recording("composer"):
        tap("切换模型",contains=True)
        locate("选择模型",contains=True)
        shot("08-models")
        tap("QA Beta",contains=True)
        marker("switches")
        locate("QA Beta",contains=True)
        tap("模型与思考强度",contains=True)
        l,t,r,b=locate("思考强度",contains=True,last=True)
        assert r-l>400, "Slider unavailable"
        y=(t+b)//2
        shell("input","swipe",l+60,y,r-52,y,840)
        time.sleep(1.08)
        assert marker("slider-commits").read_text().splitlines()==['high']
        tap("完成")
        locate("hello",contains=True)
        locate("QA Beta",contains=True)
        tap("发送")
        assert marker("send-count").read_text()=="1"
        locate("电脑端已收到消息",contains=True,timeout=25)
        locate("停止")
    verify("confirmed model and single high-effort release, retained draft and one acknowledged send")
    stage="stream"
    locate("这里是分段传输",contains=True,timeout=25)
    assert not any("隐藏内容不应出现" in label(n) for n in tree())
    shot("09-reply")
    verify("streamed assistant text received; hidden tool payload excluded")
    (tmp/"qa-send-complete").touch()
    tap("返回")
    stage="notification"
    tap("更多",last=True)
    locate("任务动态")
    permission='android.permission.POST_NOTIFICATIONS'
    shell('pm','revoke',app,permission,check=False)
    shell('pm','set-permission-flags',app,permission,'user-set','user-fixed')
    choose_switch("任务动态")
    locate("允许任务通知",contains=True)
    shot("17-notice-permission")
    tap("打开设置")
    time.sleep(1)
    assert any(n.get('package')=='com.android.settings' for n in tree()),"System settings not opened"
    back()
    locate("任务动态",contains=True)
    shell('pm','clear-permission-flags',app,permission,'user-set','user-fixed')
    shell('pm','grant',app,permission)
    verify("B4 通知拒权后可直达系统设置，返回应用后能重新开启")
    choose_switch("任务动态")
    time.sleep(.8)
    shot("10-settings")
    tap("会话",last=True)
    stage="stop"
    tap("执行中任务",contains=True)
    x,y,r,b=locate("停止")
    assert (y+b)/2>1000,"Stop must be inside the composer"
    left,top,right,bottom=locate("展开执行记录",contains=True)
    print("Execution row",right-left,bottom-top,flush=True)  # 单位为像素
    if not 92<=bottom-top<=100:
        supplemental_failures.append("48dp execution row")
    shot("10-stop")
    with recording("task"):
        tap("展开执行记录",contains=True)
        locate("运行命令",contains=True)
        locate("1 步失败",contains=True)
        shot("10-steps")
        tap("收起执行记录",contains=True)
        locate("展开执行记录",contains=True)
    if 92<=bottom-top<=100:
        verify("six execution steps occupy a single collapsed row and expand with failure and duration")
    supplemental("notification",check_notice)
    supplemental("waiting",check_waiting_notice)
    tap("停止")
    shot("10-confirm")
    tap("取消")
    assert not (tmp/"qa-stopped").exists()
    tap("停止")
    tap("停止任务")
    assert marker("stopped").read_text().strip()=="1"
    locate("停止",absent=True)
    verify("stop in send position, cancel preserved task, one confirmed abort")
    tap("返回")
    stage="reading"
    tap("很长很长的历史",contains=True)
    locate("历史正文64",contains=True,timeout=30)
    profile_drag("history-1",322,279,322,1134)
    profile_drag("history-2",322,279,322,1134)
    locate("回到底部",contains=True)
    anchor=reading_anchor()
    shot("10-reading")
    tap("更多操作")
    locate("上下文占用",contains=True)
    (tmp/"qa-stream-while-reading").touch()
    marker("streamed-while-reading")
    tap("关闭")
    locate("新回复",contains=True)
    after=reading_anchor()
    assert anchor.keys()==after.keys() and all(abs(anchor[k]-after[k])<=2 for k in anchor)
    shot("10-anchored")
    tap("回到底部",contains=True)
    locate("阅读时新增的回复",contains=True)
    shot("10-resumed")
    verify("incoming text and opening a panel preserve reading position within two pixels; return to latest works")
    tap("返回")
    stage="assistant"
    tap("Mlin",last=True)
    tap("请求电脑授权",timeout=25)
    marker("mlin-prompts")
    locate("今天想聊点什么",contains=True,timeout=24)
    locate("android.widget.EditText")
    assert not any("请求电脑授权" in label(n) for n in tree() if n.get("package")==app)
    shot("11-mlin")
    tap("android.widget.EditText")
    type_word("question")
    tap("发送")
    marker("mlin-sent")
    locate("本机发起的助手回复",contains=True)
    assert not any('会话权限' in label(n) or '思考强度' in label(n) for n in tree())
    shot("12-mlin-answer")
    verify("Mlin requires its own desktop authorization and shows only the conversation")
    stage="mlin-privacy"
    tap("android.widget.EditText")
    type_word("privatedraft")
    locate("privatedraft",contains=True)
    shell("input","keyevent","KEYCODE_HOME")
    time.sleep(1.6)
    shell("am","force-stop",app)
    launch()
    locate("跨端连接检查",contains=True,timeout=35)
    tap("Mlin",last=True)
    locate("android.widget.EditText",timeout=29)
    assert not any("privatedraft" in label(n) for n in tree() if n.get("package")==app)
    assert (tmp/"qa-mlin-sent").read_text().splitlines()==["sent"]
    verify("B4 Mlin 未发文字在进程重启后消失，未向电脑发送")
    (tmp/"qa-revoke-mlin").touch()
    locate("请求电脑授权",timeout=25)
    assert not any("本机发起的助手回复" in label(n) for n in tree())
    verify("Mlin revocation clears private replies")
    stage="recovery"
    tap("会话",last=True)
    home()
    tap("跨端连接检查",contains=True,timeout=25)
    locate("电脑端已收到消息",contains=True)
    (tmp/"qa-cut-relay").touch()
    marker("relay-cut")
    locate("重新连接",contains=True,timeout=42)
    shot("13-disconnected")
    (tmp/"qa-restore-relay").touch()
    locate("断线期间的桌面任务更新",contains=True,timeout=70)
    shot("14-restored")
    attempts=(tmp/"qa-send-attempts").read_text().splitlines()
    assert attempts.count('session.send')==1 and attempts.count('mlin.chat.send')==1
    verify("relay outage and reconnect restore the desktop snapshot without resending")
    stage="persistent"
    shell("am","force-stop",app)
    launch()
    locate("跨端连接检查",contains=True,timeout=35)
    home()
    assert len((tmp/"qa-connections").read_text().splitlines())>=3
    verify("cold restart reuses encrypted local pairing")
    locate("本机草稿",contains=True,absent=True)
    tap("跨端连接检查",contains=True)
    locate("断线期间的桌面任务更新",contains=True)
    assert not any(n.get('class')=='android.widget.EditText' and 'hello' in label(n) for n in tree())
    verify("B4 发送已确认的草稿在冷启动后保持清空")
    tap("返回")
    stage="appearance"
    tap("更多",last=True)
    choose_switch("减少动效")
    tap("深色",contains=True)
    shot("14-appearance")
    tap("会话",last=True)
    home()
    shot("14-dark")
    shell("am","force-stop",app)
    launch()
    locate("跨端连接检查",contains=True,timeout=35)
    tap("更多",last=True)
    locate("减少动效",contains=True)
    assert any(n.get("checked")=="true" and "减少动效开关" in label(n)
               for n in tree() if n.get("package")==app),"Reduced motion was lost"
    shot("14-settings-after-restart")
    verify("dark theme and reduced motion retained after another cold start")
    tap("会话",last=True)
    stage="preset"
    tap("新建会话")
    tap("桌面联调项目",contains=True)
    locate("开始这段会话",contains=True)
    tap("android.widget.EditText")
    type_word("keptnote")
    tap("模型与思考强度",contains=True)
    tap("切换模型",contains=True)
    tap("QA Beta",contains=True)
    locate("QA Beta",contains=True)
    shell("input","keyevent","KEYCODE_HOME")
    time.sleep(1.8)
    shell("am","force-stop",app)
    launch()
    locate("本机草稿",contains=True,timeout=38)
    tap("新会话",contains=True,last=True)
    locate("keptnote",contains=True)
    tap("android.widget.EditText")
    locate("QA Beta",contains=True)
    shot("18-preset")
    assert (tmp/"qa-send-attempts").read_text().splitlines()==['session.send','mlin.chat.send']
    verify("B4 新会话在冷启动后保留文字和预选模型，没有自动发送")
    back()
    tap("返回")
    stage="revocation"
    (tmp/"qa-revoke").touch()
    locate("扫描二维码",timeout=32)
    assert not any("跨端连接检查" in label(n) for n in tree())
    shell("am","force-stop",app)
    launch()
    locate("扫描二维码",timeout=28)
    assert not any('keptnote' in label(n) or '本机草稿' in label(n) for n in tree())
    verify("B4 电脑撤权后重启仍无草稿和项目入口")
    shot("15-revoked")
    assert (tmp/"qa-project-open-count").read_text()=="0"
    verify("revocation clears remote workspace; no desktop window opened")
    assert not supplemental_failures,"Supplemental checks failed: "+", ".join(supplemental_failures)
    errors=adb('logcat','-d','-v','brief','-s','AndroidRuntime:E','flutter:E',check=False).decode(errors='replace')
    assert not re.search(r'FATAL EXCEPTION|Unhandled Exception|RenderFlex overflowed|Dart Error',errors)
    verify("no Flutter unhandled error, layout overflow or Android fatal exception in device logs")
    print("FLUTTER_CONNECTION_OK",flush=True)

try:
    scenario()
except Exception:
    print("FAILED_STEP",stage,flush=True)
    if allow_capture and stage not in ('pair','verify'):
        shot("failure-"+stage)
        visible=[label(n) for n in tree() if n.get('package')==app and label(n)]
        safe=re.sub(r'\d{6}|momentum://\S+','[redacted]',"\n".join(visible))
        (out/'failure-labels.txt').write_text(safe[:3000],encoding='utf8')
    crash=adb('logcat','-d','-v','brief','-s','AndroidRuntime:E','flutter:E',check=False).decode(errors='replace')
    crash=re.sub(r'momentum://\S+|Bearer \S+|\b\d{6}\b','[redacted]',crash)
    (out/'crash.txt').write_text(crash[-5000:],encoding='utf8')
    raise
