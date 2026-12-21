export const EMPTY_REPLY_MESSAGE = "模型未返回答复，可以换个模型继续。";

export function hasVisibleText(text: string): boolean {
  return /[^\s\p{Cf}]/u.test(text);
}

/** Only a definitive, empty model completion is recoverable. Unknown blocks, tool
 * calls (including truncated ones), errors and cancellations must stay intact. */
export function isEmptyReply(message: { stopReason?: string; content?: unknown }): boolean {
  return (message.stopReason === "stop" || message.stopReason === "length")
    && Array.isArray(message.content)
    && message.content.every(block => block?.type === "thinking" ||
      (block?.type === "text" && typeof block.text === "string" && !hasVisibleText(block.text)));
}
