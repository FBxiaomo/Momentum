import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readAttachmentPreview } from "./attachment-preview";

let root: string;
let uploads: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-attachments-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  uploads = path.join(root, "uploads");
  fs.mkdirSync(uploads);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("opens cached images, UTF-8 files and document extracts", async () => {
  const image = path.join(uploads, "1796799113446-photo.png");
  const text = path.join(uploads, "1796799113446-notes.txt");
  const spreadsheet = path.join(uploads, "1796799113446-notes.xlsx");
  fs.writeFileSync(image, Buffer.from([1, 2, 3]));
  fs.writeFileSync(text, "项目说明\n");
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Documents").addRow(["Preview document"]);
  await workbook.xlsx.writeFile(spreadsheet);
  expect(await readAttachmentPreview(image, true)).toEqual({ kind: "image", dataUrl: "data:image/png;base64,AQID" });
  expect(await readAttachmentPreview(text)).toEqual({ kind: "text", text: "项目说明\n", truncated: false });
  expect(await readAttachmentPreview(spreadsheet)).toMatchObject({ kind: "text", text: expect.stringContaining("Preview document") });
});

it("bounds text previews and rejects lookalike directories and unsupported binary files", async () => {
  const text = path.join(uploads, "1796799113446-long.txt");
  fs.writeFileSync(text, "中".repeat(150_000));
  expect(await readAttachmentPreview(text)).toEqual({ kind: "text", text: "中".repeat(133_333), truncated: true });
  const binary = path.join(uploads, "1796799113446-bin.zip");
  fs.writeFileSync(binary, Buffer.from([0, 255, 127]));
  expect(await readAttachmentPreview(binary)).toEqual({ kind: "unavailable", reason: "unsupported" });

  const sibling = path.join(root, "uploads-other");
  fs.mkdirSync(sibling);
  const outside = path.join(sibling, "1796799113446-outside.txt");
  fs.writeFileSync(outside, "outside");
  expect(await readAttachmentPreview(outside)).toEqual({ kind: "unavailable", reason: "missing" });
  const link = path.join(uploads, "1796799113446-linked.txt");
  fs.linkSync(outside, link);
  expect(await readAttachmentPreview(link)).toEqual({ kind: "unavailable", reason: "missing" });
});
