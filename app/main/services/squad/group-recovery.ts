import { isDeepStrictEqual } from "node:util";
import type { AgentToolCall } from "@earendil-works/pi-agent-core";
import { classifyApiError } from "../../../shared/api-errors";

// 只向记录和界面传稳定的原因码，供应商的原始报错可能带有请求地址及凭据。
export function groupFailureReason(error: unknown): string | undefined {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (raw === "SQUAD_NO_PROGRESS") return "no_progress";
  if (/\b408\b|SQUAD_TIMEOUT/u.test(raw)) return "timeout";
  if (/monthly usage limit|out of budget|available balance|freeusagelimiterror|gousagelimiterror|"code"\s*:\s*"?1308\b/iu.test(raw)) return "quota";
  const code = classifyApiError(error).code;
  switch (code) {
    case "connection": case "network": return "network";
    case "service_unavailable": return "unavailable";
    case "rate_limit": case "request_too_large": case "context_limit": case "authentication":
    case "forbidden": case "quota": case "model_missing": case "certificate": case "timeout": return code;
    default: return undefined;
  }
}

const fileMutation = (name: string) => name === "write" || name === "edit";
const shell = (name: string) => name === "powershell" || name === "bash";

function sameOperation(left: AgentToolCall, right: AgentToolCall) {
  if (left.name !== right.name) return false;
  if (shell(left.name)) return left.arguments.command === right.arguments.command;
  return isDeepStrictEqual(left.arguments, right.arguments);
}

// 按模型调用维护。成功修改文件后，允许重新检查、重新测试。只读观察不会让已成功的写入失效。
export class GroupProgress {
  private mutations = new Map<unknown, AgentToolCall>();
  private observations: { call: AgentToolCall; content: unknown }[] = [];
  private failures = 0;
  private repeats = 0;

  get stalled() { return this.failures >= 4 || this.repeats >= 3; }

  redirect() {
    this.failures = this.repeats = 0;
    this.observations = [];
  }

  block(call: AgentToolCall) {
    if (this.stalled) return "No progress. Stop tools and report what was completed.";
    const previous = this.mutations.get(call.arguments.path);
    if (fileMutation(call.name) && previous && sameOperation(previous, call)) {
      return "This operation already succeeded. Check the existing file and use its result.";
    }
    // 相同命令的标签可以改变。成功执行另一条命令后允许重新查询环境（例如先构建再检查产物）。
    const lastCommand = shell(call.name) && this.observations.find(item => shell(item.call.name));
    if (lastCommand && sameOperation(lastCommand.call, call)) {
      return "This operation already succeeded. Use the prior result and finish unless a different check is necessary.";
    }
  }

  succeeded(call: AgentToolCall, content: unknown) {
    if (fileMutation(call.name)) {
      this.mutations.set(call.arguments.path, call);
      this.redirect();
      return;
    }
    // 同一路径的内容可能在检查之间发生变化。只有结果也相同时才算无进展。
    const prior = this.observations.find(item => sameOperation(item.call, call));
    if (prior && isDeepStrictEqual(prior.content, content)) this.repeats++;
    else this.repeats = 0;
    this.observations.unshift({ call, content });
  }

  // Pi 的 afterToolCall 不覆盖参数不合法、权限拒绝前拦截等路径，统一在 tool_execution_end 计数。
  finished(failed: boolean) {
    if (failed) this.failures++;
    else this.failures = 0;
  }
}
