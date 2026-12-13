#!/usr/bin/env node
/**
 * Material Design 3 Expressive Motion Physics 合规检查守卫。
 *
 * 扫描 `app/renderer/src` 与 `resources/em-mobile-web/src` 下的 `.css`、`.ts`、`.tsx` 文件，拦截违背项目动效规范的写法：
 *   1. 禁止 `transition: all`（CSS）与 `transition-all`（TSX）
 *   2. 禁止废弃变量 `--ease-smooth`、`--anim-fast`、`--anim-normal`、`--anim-slow`
 *   3. 禁止 CSS 过渡/动画声明中出现非零字面量时长或原生曲线（`ease`/`ease-in`/`ease-out`/`ease-in-out`/`linear`/`cubic-bezier(...)`/`linear(...)`）
 *   4. 禁止 TSX 中出现字面量 Tailwind 时长类（`duration-150`、`duration-[...]`）、原生曲线类（`ease-in`/`ease-out`/`ease-in-out`/`ease-linear`/`ease-[...]`）及 `animate-[...]`
 *   5. 禁止 TSX 中裸写 `transition-transform` 却未显式指定 `ease-spatial-*`（防止空间位移误落入 Effects 默认曲线）
 *   6. 禁止 TS/TSX 内联样式或 Web Animations 中硬编码原生 `easing` / 字面量过渡时长
 *
 * 合法例外（连续循环装饰动画如 spin/marquee/shimmer/MomentumMark、stagger delay 等）须在同行或上一行标注：
 *   CSS:    /* motion-allow: <原因> *\/
 *   TS/TSX: // motion-allow: <原因>
 *
 * 用法：node scripts/check-motion.mjs（已接入 `npm run check:motion` 与 `npm run lint`）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_ROOT = path.join(ROOT, "app", "renderer", "src");

const SKIP_REL_PATHS = new Set([
  "app/renderer/src/motion/tokens.css",
  "app/renderer/src/motion/tokens.ts",
]);

const ALLOW_RE = /motion-allow:\s*\S/;
const DEPRECATED_VAR_RE = /--(ease-smooth|anim-fast|anim-normal|anim-slow)\b/g;

function normalizeRel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, "/");
}

function hasAllowComment(lines, lineNumbers) {
  for (const ln of lineNumbers) {
    if (ln >= 1 && ln <= lines.length && ALLOW_RE.test(lines[ln - 1])) return true;
    if (ln >= 2 && ln <= lines.length && ALLOW_RE.test(lines[ln - 2])) return true;
  }
  return false;
}

/**
 * 剥离 CSS 注释并保留换行符数量，确保字符偏移能准确映射回原始行号。
 */
function stripCssCommentsPreserveLines(content) {
  return content.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

/**
 * 剥离 CSS `var(...)` 调用（支持嵌套括号），避免把变量名中的关键字误判为原生曲线或时长。
 */
function stripCssVarCalls(value) {
  let out = "";
  let i = 0;
  while (i < value.length) {
    if (value.startsWith("var(", i)) {
      let depth = 0;
      let j = i + 3;
      for (; j < value.length; j++) {
        if (value[j] === "(") depth++;
        else if (value[j] === ")") {
          depth--;
          if (depth === 0) {
            j++;
            break;
          }
        }
      }
      out += value.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
    } else {
      out += value[i];
      i++;
    }
  }
  return out;
}

function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * 扫描单个 CSS 文件文本并返回违规列表。
 */
export function scanCssText(filePath, content) {
  const violations = [];
  const rawLines = content.replace(/\r\n/g, "\n").split("\n");
  const stripped = stripCssCommentsPreserveLines(content.replace(/\r\n/g, "\n"));
  const strippedLines = stripped.split("\n");

  // 1. 废弃变量检查（不允许豁免）
  for (let idx = 0; idx < strippedLines.length; idx++) {
    const line = strippedLines[idx];
    for (const match of line.matchAll(DEPRECATED_VAR_RE)) {
      violations.push({
        file: filePath,
        line: idx + 1,
        rule: "deprecated-motion-var",
        message: `禁止使用已废弃的动效变量 --${match[1]}，请改用 --md-spring-spatial-* / --md-spring-effects-*`,
      });
    }
  }

  // 2. 逐条提取 transition* / animation* 声明（兼容单行与多行写法）
  const declRe = /(?<![\w-])(transition(?:-property|-duration|-timing-function)?|animation(?:-duration|-timing-function)?)\s*:\s*([^;{}]*)/g;
  for (const match of stripped.matchAll(declRe)) {
    const prop = match[1];
    const rawValue = match[2];
    const valueOffset = (match.index ?? 0) + match[0].length - rawValue.length;
    const declStartLine = lineNumberAt(stripped, match.index ?? 0);
    const cleanedValue = stripCssVarCalls(rawValue);

    // 2a. transition: all / transition-property: all（不允许豁免）
    if (prop === "transition" || prop === "transition-property") {
      const allRe = /(?<![\w-])all(?![\w-])/g;
      for (const m of cleanedValue.matchAll(allRe)) {
        const hitLine = lineNumberAt(stripped, valueOffset + (m.index ?? 0));
        violations.push({
          file: filePath,
          line: hitLine,
          rule: "no-transition-all",
          message: `禁止 ${prop}: all，请显式拆分空间属性（spatial）与效果属性（effects）`,
        });
      }
    }

    // 2b. 非零字面量时长
    if (
      prop === "transition"
      || prop === "transition-duration"
      || prop === "animation"
      || prop === "animation-duration"
    ) {
      const durRe = /(?<![\w.-])(\d+(?:\.\d+)?|\.\d+)(m?s)(?![\w-])/g;
      for (const m of cleanedValue.matchAll(durRe)) {
        const num = parseFloat(m[1]);
        if (num === 0) continue;
        const hitLine = lineNumberAt(stripped, valueOffset + (m.index ?? 0));
        if (hasAllowComment(rawLines, [hitLine, declStartLine])) continue;
        violations.push({
          file: filePath,
          line: hitLine,
          rule: "no-hardcoded-duration",
          message: `禁止在 ${prop} 中硬编码时长 "${m[0]}"，请改用 --md-spring-*-dur / --md-motion-duration-exit（连续循环动画请标注 /* motion-allow: ... */）`,
        });
      }
    }

    // 2c. 原生缓动曲线或业务侧手写 linear(...)
    if (
      prop === "transition"
      || prop === "transition-timing-function"
      || prop === "animation"
      || prop === "animation-timing-function"
    ) {
      const easeRe = /cubic-bezier\s*\(|(?<![\w-])linear\s*\(|(?<![\w-])(ease-in-out|ease-in|ease-out|ease|linear)(?![\w-])/g;
      for (const m of cleanedValue.matchAll(easeRe)) {
        const hitLine = lineNumberAt(stripped, valueOffset + (m.index ?? 0));
        if (hasAllowComment(rawLines, [hitLine, declStartLine])) continue;
        violations.push({
          file: filePath,
          line: hitLine,
          rule: "no-raw-easing",
          message: `禁止在 ${prop} 中使用原生曲线 "${m[0].trim()}"，请改用 --md-spring-spatial-* / --md-spring-effects-* / --md-motion-ease-exit`,
        });
      }
    }
  }

  return violations;
}

/**
 * 简单剔除 TS/TSX 注释文本但保留行结构（仅剥离 // 行注释与 /* ... *\/ 块注释，避免破坏字符串中的 http://）。
 */
function stripCodeCommentsPreserveLines(content) {
  let out = "";
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];
    if (inSingle) {
      out += ch;
      if (ch === "\\" && i + 1 < content.length) {
        out += content[i + 1];
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === "\\" && i + 1 < content.length) {
        out += content[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === "\\" && i + 1 < content.length) {
        out += content[i + 1];
        i += 2;
        continue;
      }
      if (ch === "`") inTemplate = false;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < content.length && content[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) {
        out += content[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < content.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "`") inTemplate = true;
    out += ch;
    i++;
  }
  return out;
}

/**
 * 扫描单个 TS/TSX 文件文本并返回违规列表。
 */
export function scanTsText(filePath, content) {
  const violations = [];
  const normalized = content.replace(/\r\n/g, "\n");
  const rawLines = normalized.split("\n");
  const codeLines = stripCodeCommentsPreserveLines(normalized).split("\n");

  for (let idx = 0; idx < codeLines.length; idx++) {
    const line = codeLines[idx];
    const ln = idx + 1;
    const allowed = hasAllowComment(rawLines, [ln]);

    // 1. 废弃变量
    for (const m of line.matchAll(DEPRECATED_VAR_RE)) {
      violations.push({
        file: filePath,
        line: ln,
        rule: "deprecated-motion-var",
        message: `禁止使用已废弃的动效变量 --${m[1]}`,
      });
    }

    // 2. transition-all（不允许豁免）
    if (/(?<![\w-])transition-all(?![\w-])/.test(line)) {
      violations.push({
        file: filePath,
        line: ln,
        rule: "no-transition-all",
        message: "禁止使用 transition-all，请改用 motion-surface、transition-colors 或显式拆分 spatial/effects",
      });
    }

    // 3. Tailwind 字面量时长类（放行 duration-0）
    const twDurRe = /(?<![\w-])duration-(\d+|\[[^\]]+\])(?![\w-])/g;
    for (const m of line.matchAll(twDurRe)) {
      if (m[1] === "0" || m[1] === "[0ms]" || m[1] === "[0s]") continue;
      if (allowed) continue;
      violations.push({
        file: filePath,
        line: ln,
        rule: "no-tailwind-raw-duration",
        message: `禁止使用字面量时长类 "${m[0]}"，请改用 duration-spatial-* / duration-effects-* / duration-exit 或直接依赖默认过渡`,
      });
    }

    // 4. Tailwind 原生曲线类
    const twEaseRe = /(?<![\w-])ease-(in-out|in|out|linear|\[[^\]]+\])(?![\w-])/g;
    for (const m of line.matchAll(twEaseRe)) {
      if (allowed) continue;
      violations.push({
        file: filePath,
        line: ln,
        rule: "no-tailwind-raw-easing",
        message: `禁止使用原生缓动类 "${m[0]}"，请改用 ease-spatial-* / ease-effects-* / ease-exit`,
      });
    }

    // 5. Tailwind 字面量 animate-[...]
    const twAnimRe = /(?<![\w-])animate-\[[^\]]+\]/g;
    for (const m of line.matchAll(twAnimRe)) {
      if (allowed) continue;
      violations.push({
        file: filePath,
        line: ln,
        rule: "no-tailwind-raw-animate",
        message: `禁止使用字面量动画类 "${m[0]}"，请改用 motion-drawer-in/card-in/tab-in/toast-in 或在连续循环动画处标注 // motion-allow: ...`,
      });
    }

    // 6. 裸写 transition-transform 未显式配 ease-spatial-*
    if (/(?<![\w-])transition-transform(?![\w-])/.test(line)) {
      const windowText = codeLines.slice(Math.max(0, idx - 2), Math.min(codeLines.length, idx + 3)).join(" ");
      const hasSpatialEase = /ease-spatial-|motion-spatial-/.test(windowText);
      if (!hasSpatialEase && !allowed) {
        violations.push({
          file: filePath,
          line: ln,
          rule: "spatial-transform-needs-spring",
          message: "transition-transform 属于空间位移，必须显式配合 ease-spatial-* 与 duration-spatial-*（或使用 motion-spatial-fast）",
        });
      }
    }

    // 7. 内联 style 对象中的硬编码 transition* / animation* 字符串或 Web Animations 原生 easing
    const inlineTransitionRe = /\b(?:transition|transitionProperty|transitionDuration|transitionTimingFunction|animation|animationDuration|animationTimingFunction)\s*:\s*["'`]([^"'`]+)["'`]/g;
    for (const m of line.matchAll(inlineTransitionRe)) {
      const val = stripCssVarCalls(m[1]);
      if (/^\s*none\s*$/i.test(val)) continue;
      if (/(?<![\w-])all(?![\w-])/.test(val)) {
        violations.push({
          file: filePath,
          line: ln,
          rule: "no-transition-all",
          message: `禁止在内联样式中写 "${m[0]}"`,
        });
        continue;
      }
      if (!allowed) {
        const badDur = [...val.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?|\.\d+)(m?s)(?![\w-])/g)].find((d) => parseFloat(d[1]) !== 0);
        const badEase = val.match(/cubic-bezier\s*\(|(?<![\w-])linear\s*\(|(?<![\w-])(ease-in-out|ease-in|ease-out|ease|linear)(?![\w-])/);
        if (badDur || badEase) {
          violations.push({
            file: filePath,
            line: ln,
            rule: "no-inline-raw-motion",
            message: `禁止在内联样式中硬编码动效时长或原生曲线："${m[0]}"，请改用 M3 CSS 变量或 motionTiming()`,
          });
        }
      }
    }

    const waapiEasingRe = /\beasing\s*:\s*["'`](ease-in-out|ease-in|ease-out|ease|linear|cubic-bezier\([^"'`]*\))["'`]/g;
    for (const m of line.matchAll(waapiEasingRe)) {
      if (allowed) continue;
      violations.push({
        file: filePath,
        line: ln,
        rule: "no-raw-waapi-easing",
        message: `禁止在 JS 动画中硬编码原生 easing "${m[1]}"，请改用 motionTiming(el) 中的 spatial* / effects* / exit`,
      });
    }
  }

  return violations;
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "assets") continue;
      walkFiles(full, out);
    } else if (/\.(css|ts|tsx)$/.test(entry.name)) {
      if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

export function scanMotionDirectory(dir = SCAN_ROOT) {
  const files = walkFiles(dir);
  const violations = [];
  for (const file of files) {
    const rel = normalizeRel(file);
    if (SKIP_REL_PATHS.has(rel)) continue;
    const content = fs.readFileSync(file, "utf8");
    const found = file.endsWith(".css") ? scanCssText(rel, content) : scanTsText(rel, content);
    violations.push(...found);
  }
  return { filesCount: files.length, violations };
}

function main() {
  const desktop = scanMotionDirectory();
  const mobile = scanMotionDirectory(path.join(ROOT, "resources", "em-mobile-web", "src"));
  const filesCount = desktop.filesCount + mobile.filesCount;
  const violations = [...desktop.violations, ...mobile.violations];
  if (violations.length > 0) {
    console.error(`[check-motion] ✗ 发现 ${violations.length} 处 Motion Physics 规范违规（扫描 ${filesCount} 个文件）：\n`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}]`);
      console.error(`    ${v.message}`);
    }
    console.error("\n详见规范：design-assets/guides/motion-physics-system.md");
    process.exit(1);
  }
  console.log(`[check-motion] ✓ 已扫描 ${filesCount} 个前端文件，0 处动效规范违规`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
