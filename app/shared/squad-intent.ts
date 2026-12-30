// 只识别用户当前消息中的明确指令。引文、模型回复、历史操作都不能触发调度。
// 用等长空格遮住 Markdown 引文、代码和字符串，保留插入点位置供输入框共享判断。
export function groupAddressText(raw: string) {
  if (!/[@＠]/u.test(raw)) return raw;
  const mask = (text: string) => " ".repeat(text.length);
  let fence = "";
  return raw.split("\n").map(line => {
    const block = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      if (block?.startsWith(fence) && line.trim() === block) fence = "";
      return mask(line);
    }
    if (block) { fence = block; return mask(line); }
    if (/^\s*>/u.test(line)) return mask(line);
    return line.replace(/`[^`]*(?:`|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)/gu, mask);
  }).join("\n");
}

export function withoutGroupAddress(text: string) {
  return text.trim().replace(/^(?:[@＠][\p{L}\p{N}_-]+(?:[\s，,、。！？!?:：]+|$))+/u, "")
    .replace(/[。.!！?？\s]+$/u, "").trim();
}

export function addressedByName<T extends { name: string }>(members: T[], text: string): T | undefined {
  const message = withoutGroupAddress(text);
  if (message.length > 800) return;
  const contact = contactName(message);
  if (contact) return members.find(member => member.name.toLowerCase() === contact.toLowerCase());
  for (const member of members) {
    const name = member.name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&");
    if (new RegExp("^(?:(?:请|麻烦|帮我|请你|再|重新|再帮我){0,3}" +
        "(?:(?:呼叫|联系|叫|喊|找|问|通知|唤醒)(?:一下|一声|问)?|让|换成|交给|请)\\s*" + name +
        "(?:$|[\\s，,：:]|回答|回复|来说|说一下|处理|来做|来执行|执行|继续|重试|看一下|看看|帮我)|" +
        "(?:please\\s+)?(?:ask|call|ping|contact|retry)\\s+" + name + "(?:\\s|$))", "iu").test(message)) return member;
  }
}

// 只有完整的呼叫语句才触发点名。找不到对应成员时交给输入框提示，不转给负责人猜测。
export function contactName(text: string) {
  if (text.length > 120) return;
  const message = deliveryRequest(text);
  const match = /^(?:(?:再|重新)?(?:呼叫|联系|喊|叫|唤醒|通知)(?:一下|一声)?\s*([\p{L}\p{N}_-]+)|让([\p{L}\p{N}_-]+)(?:说话|回答|回复)(?:一下)?|(?:call|ping|contact)\s+([\p{L}\p{N}_-]+)(?: again)?)$/iu.exec(message);
  return match && (match[1] || match[2] || match[3]);
}

export type GroupIntent = "empty" | "greet" | "contact" | "deliver" | "opinion" | "stop" | "pause" | "resume" |
  "quiet" | "direct" | "skipChecks" | "handoff" | "normal";

export function localGroupRequest(text: string, quote?: string) {
  return ["deliver", "empty", "quiet", "stop", "pause", "skipChecks", "handoff"].includes(groupIntent(text, quote));
}

const inspectVerb = /审查|审阅|检查|核对|排查|评审|梳理|查找|定位|查看|\b(?:review|inspect|diagnose|check|audit|trace|look into|examine)\b/iu;
const noTools = /(?:不(?:要|准|得|用)|禁止|无需|别)(?:调用|使用|访问|读取|查看|打开|操作|碰)(?:任何|我的|本地|工作区|项目)?(?:文件|工具|代码|目录|仓库)|只在(?:聊天|对话)(?:框|里|中)|只讨论|仅讨论|\b(?:do not|don't|never) (?:use (?:any )?tools|read (?:any )?files|access (?:the )?workspace)\b/iu;
const noEdits = /(?:先别|先不|暂时不|暂不|不要|禁止|别|无需|不用)(?:再|直接|动手)?(?:修改|改动|改|写入|执行|动手)(?:任何|我的|本地|工作区|项目)?(?:文件|代码|内容)?|\b(?:do not|don't|never) (?:edit|modify|change|write)(?: (?:the |any )?(?:files|code))?\b/giu;

// 只识别明确指向工作区的核查。它只能收紧本轮工具权限，不能让普通提问获得写权限。
export function groupInspectionRequested(raw: string) {
  if (noTools.test(raw)) return false;
  // “请核对项目文件，不要修改”仍要读原文。只移除禁止写入的约束用于识别，原话完整发给成员。
  const text = withoutGroupAddress(raw.replace(noEdits, " "));
  if (groupIntent(text) !== "normal" || /怎样|怎么|如何|能不能|可以吗|只需回答|\b(?:how (?:to|can|do|would)|explain|discuss)\b/iu.test(text)) return false;
  if (/修改|改动|修复|重构|执行|运行|创建|保存|写入|删除|安装|部署|提交|完善|优化|调整|添加|新增|落地|实现一个|\b(?:change|edit|fix|refactor|execute|run|create|write|delete|install|deploy|commit|implement|optimi[sz]e|update|add)\b/iu.test(text)) return false;
  // 输入框每次编辑都会检查。识别扩展名只需点前的一个字符，避免逐字回溯整段无空格文本。
  return inspectVerb.test(text) &&
    /仓库|项目|工作区|文件|源码|代码|目录|实现|调用链|依赖|变更|\b(?:repo(?:sitory)?|project|workspace|files?|code|codebase|directory|sources?|implementation|dependencies|diff|changes)\b|[\p{L}\p{N}_-]\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cpp|cs|md|json|txt|csv|tsv|vue|css|html|sql|yml|yaml)\b/iu.test(text);
}

// 只用于划分主查范围。这里不会打开路径，工具实际读取时仍逐次走工作区与权限检查。
export function inspectionFiles(text: string) {
  const paths = new Set<string>();
  const source = withoutGroupAddress(text)
    .replace(/^(?:请|请你|帮我|麻烦|先){0,3}(?:审查|审阅|检查|核对|排查|评审|梳理|查找|定位|查看)(?:一下)?(?:项目(?:里的|中的|的)?)?(?:文件)?/u, " ")
    .replace(/(?:^|\n)[ \t]*(?:```|~~~)[\s\S]*?(?:\n[ \t]*(?:```|~~~)[^\n]*|$)/gu, "\n");
  for (const match of source.matchAll(/(?:^|[\s(（，、,：:;；"“‘'`])(?:\.\/)?((?:[\p{L}\p{N}_.-]+[/\\])*[\p{L}\p{N}_.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cpp|cs|md|json|txt|csv|tsv|vue|css|html|sql|yml|yaml))(?=$|[\s)），、,。;；:：!?！？"”’'`]|[.](?:\s|$))/giu)) {
    const file = match[1]!.replaceAll("\\", "/");
    if (file.length > 256 || file.split("/").some(part => part === "." || part === "..")) continue;
    paths.add(file);
    if (paths.size > 16) return [];
  }
  return [...paths];
}

export function shareInspectionFiles(text: string, count: number) {
  const files = inspectionFiles(text);
  // “每个文件 / 每位讲者”描述核对对象。只在明确指定成员都要独立检查或顺序检查时取消分摊。
  if (!count || files.length < count ||
    /每(?:人|一?[个位](?:人|成员|模型|助手|参与者|都))|各自(?:都|完整)|全部成员|逐一互审|依次|按顺序|\b(?:each (?:member|agent|reviewer)|everyone|sequentially|in order)\b/iu.test(text)) return;
  return Array.from({ length: count }, (_, i) => files.filter((_, index) => index % count === i));
}

// 判断是否应有真实分工。末尾的验收条件不能把前面明确的执行要求变成咨询。
export function groupExecutionRequested(text: string) {
  const intent = groupIntent(text);
  if (intent === "direct" || intent === "resume") return true;
  if (intent !== "normal" || /先不|不要|暂不|别动|只讨论|只分析|\b(?:don't|do not)\b/iu.test(text)) return false;
  const statement = text.split(/(?:[，,。;；\n]\s*(?:请)?(?:先|再|然后|最后)?|并且?|再)(?:确认|检查|验证|核对|测试)|[,;]\s*(?:then\s+)?(?:check|verify|test|confirm)\b/iu, 1)[0]!;
  if (/是否|能否|如何|怎么做|[?？]|\b(?:how|should|discuss|explain)\b/iu.test(statement)) return false;
  return /(?:把|将|给|请|帮我|麻烦).{0,48}(?:放大|扩大|缩小|加宽|加大|调低|调整|补充|增加|加上|换成|换为|移除|删掉|完善|做出来)|修改|改成|改为|改好|改一下|调整|实现|重构|编写|修复|优化|制作|创建|新增|生成|执行|动手|开发|做一个|做个|按.{0,20}方案做|\b(?:build|implement|fix|create|edit|modify|refactor|execute|write|optimi[sz]e)\b/iu.test(statement);
}

export function deliveryRequest(raw: string) {
  return withoutGroupAddress(raw).replace(/^(?:别聊了|不用讨论了|别讨论了|不要再讨论了)[，,。\s]+/u, "")
    .replace(/^(?:麻烦你|帮我|请你|请|please\s+|how about\s+)\s*/iu, "");
}

// 只有明确要求工作区实际变更的请求才要求操作证据。撰写回复、解释和只读检查不在此列。
export function expectsWorkspaceChange(raw: string) {
  if (!groupExecutionRequested(raw) || groupInspectionRequested(raw)) return false;
  return /项目|仓库|文件|应用|网页|页面|代码|写入|落盘|保存到|修改|修复|重构|目录|接口|脚本|[\p{L}\p{N}_-]\.[a-z0-9]{1,8}\b|\b(?:repo(?:sitory)?|workspace|project|file|folder|app|page|code|script|fix|refactor|implement|feature|api)\b/iu.test(withoutGroupAddress(raw));
}

export function groupIntent(raw: string, quote?: string): GroupIntent {
  const text = deliveryRequest(raw);
  if (quote && /^(?:嗯哼|嗯+|哦+|好的?|ok|okay|yes|yep)?$/iu.test(text)) return "opinion";
  if (!text) return "empty";
  if (/^(?:停|停止|停止执行|取消(?:任务|执行)?|别做了|终止|stop(?: now)?|cancel)$/iu.test(text)) return "stop";
  if (/^(?:暂停(?:一下|执行)?|先停一下|等一下|先等等|pause|hold on)$/iu.test(text)) return "pause";
  if (/^(?:继续|继续执行|恢复执行|resume|continue)$/iu.test(text)) return "resume";
  if (/^(?:换个人(?:做|处理|执行)?|换一个人(?:做|处理)?|换个成员|someone else|switch worker)$/iu.test(text)) return "handoff";
  if (/^(?:不用(?:再)?(?:验证|测试|检查|验收)了?|跳过(?:验证|测试|检查|验收)|skip (?:the )?(?:checks?|tests?|verification))$/iu.test(text)) return "skipChecks";
  if (/^(?:先?(?:别|不用|不要)(?:再)?(?:聊|讨论|说)了?|停止讨论|结束讨论|stop (?:talking|discussing)|no more discussion)$/iu.test(text)) return "quiet";
  if (/^(?:执行|直接(?:做|执行|动手|开始)|马上执行|现在就做|just do it|execute now)(?:吧|了)?$/iu.test(text)) return "direct";
  if (/^(?:哈[喽啰罗]|你们?好(?:呀|啊)?|大家好|在吗|嗨|你怎么不说话|hello(?: everyone)?|hi(?: there)?|hey|are you there)$/iu.test(text)) return "greet";
  if (contactName(text)) return "contact";
  // 聊天交付与明确禁止使用工具的约束优先于“写、生成、检查”等动词。
  if (noTools.test(text)) return "opinion";
  if (!/文件|目录|项目|保存|写入|落盘|仓库|源码|代码|附件|\b(?:file|folder|save|project|code|repo|repository|write to disk)\b/iu.test(text) &&
    /(?:写|起草|改写|润色|生成|创作|撰写).{0,16}(?:一首诗|故事|文案|宣传语|邮件|发言稿|演讲稿|短文|自我介绍|邀请函|开场白)|\b(?:write|draft|rewrite|compose)\b.{0,32}\b(?:poem|email|letter|story|speech|copy|essay|introduction|message)\b/iu.test(text)) return "opinion";
  if (/(?:先(?:别|不|不要)|暂时不|不要|禁止|别)(?:再|直接|动手)?(?:修改|改动|改代码|写文件|执行|动手|动代码|动文件)|(?:只|仅)(?:讨论|分析|给建议)|\b(?:do not|don't) (?:edit|modify|write|execute|implement)\b/iu.test(text)) return "opinion";
  if (/^(?:你们?(?:怎么|咋)看|大家怎么看|有什么(?:看法|建议|意见)|讨论一下|聊聊|what do you think|thoughts)(?:$|[，,：:\s])/iu.test(text)
    || /^(?:只讨论|先讨论|先不修改|只分析|只给建议|只需讨论|discussion only|just discuss)/iu.test(text)
    || /(?:先不修改|先不要修改|不要动代码|只给建议|仅分析|只分析|别改文件|do not (?:edit|modify|change) (?:the )?(?:files|code))[)）\s]*$/iu.test(text)) return "opinion";
  if (text.length > 180 || /[\r\n]/u.test(text)) return "normal";
  if (/^(?:再|直接)?(?:发给我|发我|给我|发过来|直接交付|只要文件)$/u.test(text) ||
    /^(?:(?:just )?(?:send|give|show|share|link|open)(?: me)?|where is) (?:it(?: again)?|(?:the |a )?(?:(?:existing|runnable|output|project|html|download) )?(?:file|link|artifact|page|entry point|path|screenshots?|images?|renders?)(?: link)?)$/iu.test(text) ||
    /^(?:send|give|show|share|open)(?: me)? (?:the )?(?:"[^"]+\.[a-z0-9]{1,8}"|[^\s"<>]+\.[a-z0-9]{1,8})$/iu.test(text)) return "deliver";
  const request = text.replace(/^(?:麻烦|再|直接|现在|赶紧|就|只需|只要|给我一个|给我个|我要|给我|把|给个|提供|发我|我想要|发给我|请|只){1,4}/u, "");
  const rest = request.replace(/(?:链接|文件|地址|路径|入口|网页|成品|交付物|截图|图片|渲染图|效果图|页面|项目|结果|html)/giu, "#")
    .replace(/(?:上次|刚才|之前|已经|能够|可以|直接|现有|做好|那个|这个|最终|对应|运行|打开|下载|交付|本地|在哪里|在哪|发给我|给我|发我|发过来|发一下|发出来|就行|就好|即可|一下|能|可|的|呢|吧|\s)/gu, "");
  if (/^#+$/u.test(rest) && !request.includes("#") && !/^(?:直接)?运行(?:项目|网页|页面|文件)$/u.test(request)) return "deliver";
  if (/^(?:打开)?[^\s，。！？,!?]+?\.[a-z0-9]{1,8}(?:的?(?:链接|路径|文件|地址))?(?:发我|给我|发给我|在哪(?:里)?)?$/iu.test(request)
    && !inspectVerb.test(request)
    && !/写|做|创建|修改|修复|打包|生成|新建|删除|不要|运行一下|测试|检查|替换|改动|重构|验证|安装|上传|部署|解释|分析|读取|改成|改为|重命名|重做|执行|^运行/u.test(request)
    && !/^(?:https?:|www\.)/iu.test(request)) return "deliver";
  return "normal";
}
