import { lstat, open } from "node:fs/promises";
import type { GroupFile } from "../../../shared/squad";
import { resolveGroupFile } from "./group-delivery";
import type { GroupDirectory } from "./group-workspace";

// Decode only in Chromium. Bound both the encoded IPC payload and the decoded pixel count.
function dimensions(data: Buffer, png: boolean) {
  if (png) {
    if (data.toString("hex", 0, 8) === "89504e470d0a1a0a" && data.toString("ascii", 12, 16) === "IHDR"
      && !data.includes("acTL")) return [data.readUInt32BE(16), data.readUInt32BE(20)] as const;
  } else if (data.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < data.length && data[i] === 255;) {
      const marker = data[i + 1];
      if (marker === 255) { i++; continue; }
      const size = data.readUInt16BE(i + 2);
      if (size < 2 || i + 2 + size > data.length || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        return [data.readUInt16BE(i + 7), data.readUInt16BE(i + 5)] as const;
      }
      i += 2 + size;
    }
  }
  throw Error("SQUAD_FILE");
}

export async function groupImage(directory: GroupDirectory, file: GroupFile) {
  if (!/\.(png|jpe?g)$/i.test(file.path)) throw Error("SQUAD_FILE");
  const { absolute } = await resolveGroupFile(directory, file);
  const handle = await open(absolute, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size < 24 || info.size > 8 * 1024 * 1024) throw Error("SQUAD_FILE");
    await resolveGroupFile(directory, file);
    const current = await lstat(absolute);
    if (current.dev !== info.dev || current.ino !== info.ino) throw Error("SQUAD_FILE");
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw Error("SQUAD_FILE");
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== info.size || after.ctimeMs !== info.ctimeMs || after.nlink !== 1) throw Error("SQUAD_FILE");
    directory.check();
    const png = /\.png$/i.test(file.path);
    const [width, height] = dimensions(data, png);
    if (!width || !height || width > 8192 || height > 8192 || width * height > 12_000_000) throw Error("SQUAD_FILE");
    return "data:image/" + (png ? "png" : "jpeg") + ";base64," + data.toString("base64");
  } finally { await handle.close(); }
}
