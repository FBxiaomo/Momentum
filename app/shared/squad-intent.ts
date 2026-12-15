// 只识别用户当前消息中的明确指令。引文、模型回复、历史操作都不能触发调度。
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

// Used to detect a missing dispatch. Never grants tools or interprets quoted text as authorization.
export function groupExecutionRequested(text: string) {
  const intent = groupIntent(text);
  if (intent === "direct" || intent === "resume") return true;
  if (intent !== "normal" || /先不|不要|暂不|别动|只讨论|只分析|是否|能否|如何|怎么做|[?？]|\b(?:how|should|discuss|explain|don't|do not)\b/iu.test(text)) return false;
  return /(?:把|将|给|请|帮我|麻烦).{0,48}(?:放大|扩大|缩小|加宽|加大|调低|调整|补充|增加|加上|换成|换为|移除|删掉|完善|做出来)|修改|改成|改为|改好|改一下|调整|实现|重构|编写|修复|优化|制作|创建|新增|生成|执行|动手|开发|做一个|做个|按.{0,20}方案做|\b(?:build|implement|fix|create|edit|modify|refactor|execute|write)\b/iu.test(text);
}

export function deliveryRequest(raw: string) {
  return withoutGroupAddress(raw).replace(/^(?:别聊了|不用讨论了|别讨论了|不要再讨论了)[，,。\s]+/u, "")
    .replace(/^(?:麻烦你|帮我|请你|请|please\s+|how about\s+)\s*/iu, "");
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
    && !/写|做|创建|修改|修复|打包|生成|新建|删除|不要|运行一下|测试|检查|替换|改动|重构|验证|安装|上传|部署|解释|分析|读取|改成|改为|重命名|重做|执行|^运行/u.test(request)
    && !/^(?:https?:|www\.)/iu.test(request)) return "deliver";
  return "normal";
}
