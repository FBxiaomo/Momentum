#!/usr/bin/env python3
"""从 assets/icon.svg 生成透明底的桌面应用图标。依赖 Python Pillow。

python scripts/gen-appicon.py          # 亮暗主题 PNG、通用 PNG 与 ICO
python scripts/gen-appicon.py --icns   # 另生成 macOS 应用及 DMG 卷图标
"""

import argparse
import re
import struct
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageDraw

ASSETS = Path(__file__).resolve().parent.parent / "assets"
SIZE = 1024
SUPERSAMPLE = 3
DOCK_SCALE = 0.84
DARK_THEME_MARK = "#f2f2f2"
SYSTEM_MARK = "#6f6f6f"
# 保留 Windows 系统常用尺寸，避免任务栏和快捷方式临时缩放。
ICO_SIZES = [(size, size) for size in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)]
ICNS_SIZES = (32, 64, 128, 256, 512, 1024)


def render_mark(source: Path, *, color: str | None = None, scale: float = 1.0,
                keyline: bool = False) -> Image.Image:
    """按 SVG 的 viewBox 渲染三个封闭笔画，系统通用图标带浅色细描边。"""
    svg = ET.parse(source).getroot()
    x, y, width, height = map(float, svg.attrib["viewBox"].split())
    if width != height:
        raise ValueError(f"{source.name} 需要正方形 viewBox")
    hi = SIZE * SUPERSAMPLE
    factor = hi * scale / width
    offset = (hi - hi * scale) / 2
    art = Image.new("RGBA", (hi, hi))
    draw = ImageDraw.Draw(art)
    polygons = []
    for polygon in svg.findall("{http://www.w3.org/2000/svg}polygon"):
        coords = iter(map(float, re.split(r"[\s,]+", polygon.attrib["points"].strip())))
        polygons.append([
            ((px - x) * factor + offset, (py - y) * factor + offset)
            for px, py in zip(coords, coords, strict=True)
        ])
    if not polygons:
        raise ValueError(f"{source.name} 缺少图形笔画")

    if keyline:
        # 只描图形边缘，边线宽度小于相邻笔画间距。
        for points in polygons:
            draw.line(points + [points[0]], fill="#fafafa", width=round(1.45 * factor),
                      joint="curve")

    for points in polygons:
        draw.polygon(points, fill=color or svg.attrib["fill"])
    return art.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def write_ico(im: Image.Image, sizes: list[tuple[int, int]], out: Path) -> None:
    """写标准 ICO：每帧 32bpp BMP（BITMAPINFOHEADER 高字段 = 2×H）+ AND 掩码（1 = 透明）。

    不用 Pillow 的 ICO 保存：它默认写 PNG 帧，`bitmap_format="bmp"` 时又省略 AND 掩码——
    这两种"半标准"结构会让 electron-builder 给 exe 注入图标资源那一步出问题，表现为
    「程序本体图标异常（方角）、而 NSIS 编译的卸载程序图标正常」（用户实测分叉）。
    """
    frames: list[bytes] = []
    for w, _h in sizes:
        px = im.resize((w, w), Image.LANCZOS)
        xor = bytearray()
        row_bytes = ((w + 31) // 32) * 4
        mask = bytearray(row_bytes * w)
        for y in range(w - 1, -1, -1):          # BMP 自下而上
            for x in range(w):
                r, g, b, a = px.getpixel((x, y))
                xor += bytes((b, g, r, a))
                if a <= 127:                     # 透明 → AND 掩码该位置 1
                    mask[(w - 1 - y) * row_bytes + (x >> 3)] |= 0x80 >> (x & 7)
        hdr = struct.pack("<IiiHHIIiiII", 40, w, w * 2, 1, 32, 0, len(xor), 0, 0, 0, 0)
        frames.append(bytes(hdr) + bytes(xor) + bytes(mask))

    offset = 6 + 16 * len(frames)
    dirs, blobs = bytearray(), bytearray()
    for (w, _h), blob in zip(sizes, frames):
        dirs += struct.pack("<BBBBHHII", 0 if w >= 256 else w, 0 if w >= 256 else w, 0, 0, 1, 32, len(blob), offset)
        blobs += blob
        offset += len(blob)
    out.write_bytes(struct.pack("<HHH", 0, 1, len(frames)) + bytes(dirs) + bytes(blobs))


def build_icns(image: Image.Image, dest: Path) -> None:
    reps = [image.resize((size, size), Image.Resampling.LANCZOS) for size in ICNS_SIZES]
    image.save(dest, append_images=reps)


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 Momentum 桌面应用图标")
    parser.add_argument("--icns", action="store_true", help="同时生成 macOS ICNS 图标")
    args = parser.parse_args()
    source = ASSETS / "icon.svg"

    light = render_mark(source, scale=DOCK_SCALE)
    dark = render_mark(source, color=DARK_THEME_MARK, scale=DOCK_SCALE)
    system = render_mark(source, color=SYSTEM_MARK, keyline=True)
    light.save(ASSETS / "appicon-light.png")
    dark.save(ASSETS / "appicon-dark.png")
    system.save(ASSETS / "icon.png")
    write_ico(system, ICO_SIZES, ASSETS / "icon.ico")

    if args.icns:
        build_icns(system, ASSETS / "icon.icns")
        volume = render_mark(source, color=SYSTEM_MARK, scale=DOCK_SCALE, keyline=True)
        build_icns(volume, ASSETS / "icon-volume.icns")


if __name__ == "__main__":
    main()
