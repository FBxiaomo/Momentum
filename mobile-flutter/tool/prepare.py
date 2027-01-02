"""仅复制共享运行时文件和 Android Gradle 启动器。既有 App 的界面和 Activity 不进入开发版。"""
import json
import re
import shutil
from pathlib import Path

base = Path(__file__).resolve().parents[1]
source = base.parent
dart = base / 'lib'
dart.mkdir(exist_ok=True)
host = source / 'android'
android = base / 'android'
java_path = 'app/src/main/java/com/momentum/mobile'
native = android / 'app/src/main/kotlin/com/momentum/mobile/generated'
runtime = ["DesktopLink","DesktopState","ConnectionRecovery","ConversationBuffer","HistoryWindow","ExecutionTracker","Attachments","AttachmentUpload","SessionFiles","ModelCatalog","PhoneAssistant","SessionContracts","ProjectArchives","TaskLedger","TaskNotifications","TaskMessageService","TaskIsland"]
resources = ('drawable/ic_mai.xml', 'drawable/ic_task_island.xml', 'drawable/launcher_foreground.xml',
             'drawable-nodpi/launcher_brand.png', 'mipmap-anydpi/ic_launcher.xml',
             'mipmap-anydpi-v26/ic_launcher.xml', 'mipmap-anydpi-v33/ic_launcher.xml')

def copy_file(original, dest):
    if not original.is_file():
        raise FileNotFoundError(original)
    if dest.exists() and dest.read_bytes()==original.read_bytes():
        return
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(original,dest)

for module in runtime:
    copy_file(host / java_path / (module+'.kt'), native / (module+'.kt'))
for name in resources:
    location=Path('app/src/main/res')/name
    copy_file(host/location,android/location)
for name in ('gradlew','gradlew.bat','gradle/wrapper/gradle-wrapper.jar'):
    copy_file(host/name,android/name)

spec=json.loads((source/'app/renderer/src/motion/specs.json').read_text(encoding='utf8'))
css = (source / "app/renderer/src/components/composer-send.css").read_text(encoding="utf8")
paths = re.findall(r'\.send-morph\s*\{\s*d: path\("([^"]+)"\)',css)[:2]
assert all(re.fullmatch(r'M(QL)+QZ',''.join(re.findall('[A-Za-z]',d))) for d in paths)
coords = [[float(n) for n in re.findall(r'-?\d+(?:\.\d+)?',d)] for d in paths]
assert len(coords[0]) == len(coords[1]) == 60
ds = ["// 由 tool/prepare.py 生成，使用桌面同源的按钮几何和动效参数。"]
for name, values in zip(["sendPath", "stopPath"],coords):
    ds.append(f"const {name} = <double>{values};")
for key in ['spatialTrack','spatialDefault','effectsFast','spatialFast']:
    config=spec['springs'].get(key)
    if config:
        for prop in ['damping','stiffness','durationMs']:
            if prop in config:
                ds.append(f"const {key}{prop[0].upper()+prop[1:]} = {config[prop]};")

(dart / "motion.g.dart").write_text('\n'.join(ds)+'\n',encoding='utf8')
art = json.loads((base / "tool/glyphs.json").read_text(encoding="utf8"))
ds = ["import 'dart:ui';", 'final drawings = <String, Path>{']
for label, d in art.items():

    ds.append(f"  '{label}': Path()")
    for code, segment in re.findall(r'([MLQCZ])([^MLQCZ]*)', d):
        points = segment.split()
        assert len(points) == dict(M=2,L=2,Q=4,C=6,Z=0)[code]
        method = dict(M="moveTo",L="lineTo",Q="quadraticTo",C="cubicTo",Z="close")[code]

        ds.append('    ..'+('quadraticBezierTo' if code=='Q' else method)+'('+', '.join(points)+')')

    ds[-1] += ','

ds.append('};')

(dart / "art.g.dart").write_text('\n'.join(ds)+'\n',encoding='utf8')
print('Synchronized Android runtime, icons and motion parameters.')
