import { SaxesParser } from "saxes";

const marker = "#< CLIXML";
const root = "<Objs";
const end = "</Objs>";

/** Keep only the suffix that might be a delimiter split across stderr chunks. */
function partialDelimiter(text: string, delimiter: string): number {
  for (let n = Math.min(text.length, delimiter.length - 1); n > 0; n--) {
    if (text.endsWith(delimiter.slice(0, n))) return n;
  }
  return 0;
}

/** Decode PowerShell's UTF-16 escapes after the XML parser has resolved entities. */
function decodeString(text: string): string {
  return text.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** Windows PowerShell 5.1 multiplexes native stderr and serialized records on one pipe. */
export function createPowerShellStderr() {
  let pending = "";
  let delimiter = marker;
  let output = "";
  let hasError = false;
  let errorLines: string[] = [];
  let nativeContinuation = false;

  function finishError() {
    if (!errorLines.length) return;
    const lines = errorLines;
    errorLines = [];
    const id = lines.find(line => /^\s*\+?\s*FullyQualifiedErrorId\s*:/i.test(line));
    // Out-Default can format successful native stderr as a RemoteException,
    // followed by additional message lines without their own error id.
    const native = id ? /:\s*NativeCommandError(?:Message)?\s*$/i.test(id) : nativeContinuation;
    nativeContinuation = native;
    if (!native) hasError = true;
    const readable = lines.filter((line, index) => index === 0 || !/^\+ /.test(line))
      .map(line => line.trim().replace(/^\+\s+(CategoryInfo|FullyQualifiedErrorId)\s*:/i, "$1:"));
    output += (native && id ? readable[0] : readable.join("\n")) + "\n";
  }

  // Consume each record as it closes, including long-running progress streams.
  const parser = new SaxesParser();
  let depth = 0;
  let stream = "";
  let text = "";
  let field = "";
  let source = "";
  let errorId = "";
  parser.on("opentag", tag => {
    depth++;
    if (depth === 2) {
      stream = (tag.attributes.S ?? "").toLowerCase();
      text = "";
      source = "";
      errorId = "";
    }
    field = tag.attributes.N ?? tag.name;
  });
  parser.on("text", value => {
    if (depth === 1 && value.trim()) output += value;
    if (depth === 2 || (depth === 3 && field === "ToString")) text += value;
    if (depth === 4 && field === "Source") source += value;
    if (depth === 4 && field === "FullyQualifiedErrorId") errorId += value;
  });
  parser.on("closetag", () => {
    if (depth-- !== 2) return;
    const value = decodeString(text).trimEnd();
    if (stream === "error") {
      if (errorId) {
        finishError();
        errorLines.push(value || "PowerShell Error", "FullyQualifiedErrorId: " + decodeString(errorId));
        finishError();
      } else if (value) errorLines.push(value);
      else finishError();
    } else if (stream !== "progress" && value && !(stream === "information" && source === "Write-Host")) {
      finishError();
      nativeContinuation = false;
      if (stream === "warning") output += "Warning: ";
      output += value + "\n";
    }
  });
  // A cancelled process may cut the XML short. Retain completed records and
  // any readable error text without exposing the remaining serialization.
  parser.on("error", () => {
    if (stream === "error" && depth >= 2 && text.trim()) {
      errorLines.push(decodeString(text).trimEnd());
      text = "";
    }
  });

  function feed(chunk: string, final = false): string {
    output = "";
    pending += chunk;
    while (pending) {
      const index = pending.indexOf(delimiter);
      if (index < 0) {
        const count = pending.length - (final ? 0 : partialDelimiter(pending, delimiter));
        const part = pending.slice(0, count);
        pending = pending.slice(count);
        if (delimiter === end) parser.write(part);
        else if (delimiter !== root || part.trim()) output += part;
        break;
      }
      const before = pending.slice(0, index);
      pending = pending.slice(index + delimiter.length);
      if (delimiter === marker) {
        output += before;
        delimiter = root;
      } else if (delimiter === root) {
        // Console.Error and native programs may write between the header and XML.
        output += before.replace(/^\r?\n/, "");
        parser.write(root);
        delimiter = end;
      } else {
        parser.write(before + end).close();
        finishError();
        nativeContinuation = false;
        delimiter = marker;
      }
    }
    if (final && delimiter === end) {
      parser.close();
      finishError();
    }
    return output;
  }
  return { feed, finish: () => feed("", true), get hasError() { return hasError; } };
}
