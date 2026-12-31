"""Synchronize native Android vectors with the original desktop SVG icon geometry.

python android/qa/sync-icons.py [--check] (standard library only).
"""
from pathlib import Path
import argparse
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
COMP = ROOT / "app/renderer/src/components"
DRAWABLE = ROOT / "android/app/src/main/res/drawable"
KOTLIN = ROOT / "android/app/src/main/java/com/momentum/mobile"
rounded = (COMP / "ui/RoundedIcon.tsx").read_text(encoding="utf-8")
menu = (COMP / "ui/ProjectMenuIcon.tsx").read_text(encoding="utf-8")
composer = (COMP / "composer-send.css").read_text(encoding="utf-8")
chat = (COMP / "ChatPanel.tsx").read_text(encoding="utf-8")

def find(source, pattern):
    return re.search(pattern, source, re.S).group(1)

def icon(name):
    return find(rounded, rf"(?m)^  {name}: (.*?),\n  [a-zA-Z]+:")

def paths(source):
    return re.findall(r'd="([^"]+)"', source)

def circle(cx, cy, r):
    return f"M{cx-r:g} {cy:g}a{r:g} {r:g} 0 1 0 {2*r:g} 0a{r:g} {r:g} 0 1 0 {-2*r:g} 0Z"

def rectangle(x, y, w, h, r):
    return (f"M{x+r:g} {y:g}H{x+w-r:g}a{r:g} {r:g} 0 0 1 {r:g} {r:g}"
            f"V{y+h-r:g}a{r:g} {r:g} 0 0 1 {-r:g} {r:g}H{x+r:g}"
            f"a{r:g} {r:g} 0 0 1 {-r:g} {-r:g}V{y+r:g}a{r:g} {r:g} 0 0 1 {r:g} {-r:g}Z")

def attrs(fragment, keys):
    return [float(find(fragment, rf'{key}="([.\d]+)"')) for key in keys]

def path(data, weight="1.7", fill=False, alpha=None):
    values = ['android:fillColor="#FF000000"'] if fill else []
    if alpha is not None:
        values.append(f'android:fillAlpha="{alpha}"')
    if weight is not None:
        values.extend(['android:strokeColor="#FF000000"', f'android:strokeWidth="{weight}"',
                       'android:strokeLineCap="round"', 'android:strokeLineJoin="round"'])
    values.append(f'android:pathData="{data}"')
    return "    <path " + "\n        ".join(values) + " />"

vectors = {}
def add(name, source, members, viewport=24, mirrored=False):
    rtl = ' android:autoMirrored="true"' if mirrored else ""
    vectors[f"mom_{name}.xml"] = (
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
        '    android:width="24dp" android:height="24dp"\n'
        f'    android:viewportWidth="{viewport}" android:viewportHeight="{viewport}"{rtl}>\n'
        f'    <!-- {source} -->\n' + "\n".join(members) + '\n</vector>\n')

def rounded_path(name, mirrored=False):
    original = icon(name)
    weight = re.search(r'strokeWidth="([.\d]+)"', original)
    add(name, f"Desktop RoundedIcon.{name}.",
        [path(p, weight.group(1) if weight else "1.7") for p in paths(original)], mirrored=mirrored)

for name in ("close", "add", "check", "activity"):
    rounded_path(name)
rounded_path("back", mirrored=True)
rounded_path("compose")
add("folder", "Desktop RoundedIcon.folder.", [path(find(rounded, r'const folder = "([^"]+)"'))])
folder_open = paths(icon("folderOpen"))
add("folder_open", "Desktop RoundedIcon.folderOpen; original eight-percent fill.",
    [path(folder_open[0]), path(folder_open[1], fill=True, alpha=".08")])
search = icon("search")
add("search", "Desktop RoundedIcon.search.",
    [path(circle(*attrs(find(search, r'(<circle[^>]+>)'), ["cx","cy","r"]))), path(paths(search)[0])])
desktop = icon("desktop")
add("desktop", "Desktop RoundedIcon.desktop.",
    [path(rectangle(*attrs(find(desktop, r'(<rect[^>]+>)'), ["x","y","width","height","rx"]))),
     path(paths(desktop)[0])])
# Exact right chevron from the desktop provider-model menu.
provider_menu = (COMP / "ProviderModelMenu.tsx").read_text(encoding="utf-8")
add("chevron", "Desktop ProviderModelMenu Arrow next.", [path(find(provider_menu, r'direction === "next" \? "([^"]+)"'), "2")])
add("menu", "Desktop ProjectMenuIcon; original asymmetric bars.",
    [path(paths(menu)[0], find(menu, r'strokeWidth="([.\d]+)"'))])
add("send", "Desktop composer-send.css send-morph; tint follows Android button state.",
    [path(find(composer, r'\.send-morph\s*\{\s*d: path\("([^"]+)"\)'), weight=None, fill=True)], 32)
add("latest", "Desktop ChatPanel new-msg-bubble-arrow; original 16-unit grid.",
    [path(find(chat, r'new-msg-bubble-arrow" ref=.*?<path d="([^"]+)"'), "1.8")], 16)

# Mobile-only actions: desktop 24-unit grid, 1.7 weight, rounded curves/caps/joins.
add("home", "Mobile-only home; RoundedIcon family.",
    [path("M3 10.3 10.4 3.9q1.6-1.4 3.2 0L21 10.3M5.2 9v8.1q0 3.4 3.4 3.4H10v-5.4q0-1.6 1.6-1.6h.8q1.6 0 1.6 1.6v5.4h1.4q3.4 0 3.4-3.4V9")])
add("profile", "Mobile-only profile; RoundedIcon family.",
    [path(circle(12, 7.7, 4)), path("M4.6 20.6v-1.5q0-4.6 7.4-4.6t7.4 4.6v1.5")])
add("devices", "Mobile-only computer and phone; desktop monitor/phone corner treatment.",
    [path("M12.7 17.4H6.7q-3.7 0-3.7-3.7V7.2q0-3.7 3.7-3.7h10.6Q21 3.5 21 7.2v1.1M9.7 17.4v3.2M6.4 20.6H13"),
     path(rectangle(15,10,6.5,11.5,2)), path("M18.05 18.7h.4")])
add("scan", "Mobile-only QR scan; RoundedIcon family.",
    [path("M8.1 3h-2Q3 3 3 6.1v2M15.9 3h2Q21 3 21 6.1v2M21 15.9v2Q21 21 17.9 21h-2M3 15.9v2Q3 21 6.1 21h2"),
     path(rectangle(7.2,7.2,3.5,3.5,.7)), path(rectangle(13.3,7.2,3.5,3.5,.7)),
     path(rectangle(7.2,13.3,3.5,3.5,.7)), path("M13.3 13.3h2.9v3.2h.6")])

add("chat", "Mobile conversation; RoundedIcon family.",
    [path("M8.5 18.5 4 21v-4.1q-1.5-1.4-1.5-4.1V9q0-5.5 5.5-5.5h8q5.5 0 5.5 5.5v4q0 5.5-5.5 5.5Z"),
     path("M7.5 9h9m-9 4h5")])
add("grid", "Mobile destinations; RoundedIcon family.",
    [path(rectangle(x,y,6.7,6.7,1.9)) for x in (3.3,14) for y in (3.3,14)])
add("more", "Mobile session actions.", [path(circle(x,12,1.55), None, True) for x in (5,12,19)])

parser = argparse.ArgumentParser()
parser.add_argument("--check", action="store_true")
args = parser.parse_args()
errors = []
for filename, text in vectors.items():
    dest = DRAWABLE / filename
    if args.check:
        if not dest.exists() or dest.read_text(encoding="utf-8") != text:
            errors.append(filename)
    else:
        dest.write_text(text, encoding="utf-8", newline="\n")
if args.check:
    for filename in KOTLIN.glob("*.kt"):
        content = filename.read_text(encoding="utf-8")
        if "androidx.compose.material.icons" in content or "Icons.Rounded." in content:
            errors.append(f"Material icon use: {filename.name}")
if errors:
    sys.exit("Icon parity failed: " + "; ".join(errors))
print(f"Momentum icon parity: {len(vectors)} vector resources.")
