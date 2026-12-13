/**
 * 微信 ClawBot（iLink Bot API）协议类型。
 *
 * 字段名与官方 `@tencent-weixin/openclaw-weixin`（MIT）的 `src/api/types.ts` 对齐，
 * 只保留 Momentum 实际用到的子集：文本收发、图片/文件下载、typing、扫码登录。
 *
 * **不要直接依赖那个 npm 包**：它的 `peerDependencies.openclaw >=2026.5.12` 会让安装失败，
 * 且 `index.ts` 会执行宿主版本校验后抛错。这里按字段契约自行声明。
 */

/** 业务 API 基址；扫码成功后服务端可能下发不同 baseurl，以返回值为准。 */
export const ILINK_BASE_URL = "https://ilinkai.weixin.qq.com";

/** 媒体 CDN 基址：服务端不下发，由客户端常量携带。 */
export const ILINK_CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c";

/**
 * iLink 客户端身份头。
 *
 * - `iLink-App-Id` 取自官方包 `package.json` 的 `ilink_appid`（"bot"）。
 * - `iLink-App-ClientVersion` 是 `0x00MMNNPP` 编码：major<<16 | minor<<8 | patch。
 *   这里沿用官方 channel_version 的数值语义（2.2.0 → 131584），避免服务端把客户端
 *   识别成未知版本；Momentum 自己的版本走 `bot_agent`，那条字段才是给观测用的。
 */
export const ILINK_APP_ID = "bot";
export const ILINK_CHANNEL_VERSION = "2.2.0";
export const ILINK_APP_CLIENT_VERSION = (2 << 16) | (2 << 8) | 0;

/** `base_info.bot_agent`：UA 风格，仅观测用，不参与鉴权与路由。 */
export const BOT_AGENT = "Momentum/1.0";

/** 各端点超时（毫秒）。长轮询由服务端通过 `longpolling_timeout_ms` 动态修正。 */
export const LONG_POLL_TIMEOUT_MS = 35_000;
export const API_TIMEOUT_MS = 15_000;
export const CONFIG_TIMEOUT_MS = 10_000;

/** 会话级错误码：-14 = token 失效需重新扫码；-2 = 频率限制（也可能是会话未就绪，见下）。 */
export const SESSION_EXPIRED_ERRCODE = -14;
export const RATE_LIMIT_ERRCODE = -2;

/**
 * `-2` 有两种含义，必须分开处理（Hermes adapter 的实测结论，官方文档未写明）：
 * - `errmsg` 为 `prepare failed` / `unknown error` → **会话未就绪**：iLink 不会为「用户很久没说话」
 *   的对端准备 bot 主动发送，属于确定性失败，重试无用，必须提示用户先发一条消息。
 * - 其它 `-2` → 真频率限制，应退避重试。
 */
export const STALE_SESSION_ERRMSGS = ["unknown error", "prepare failed"] as const;

export const EP_GET_UPDATES = "ilink/bot/getupdates";
export const EP_SEND_MESSAGE = "ilink/bot/sendmessage";
export const EP_SEND_TYPING = "ilink/bot/sendtyping";
export const EP_GET_CONFIG = "ilink/bot/getconfig";
export const EP_GET_UPLOAD_URL = "ilink/bot/getuploadurl";
export const EP_GET_BOT_QRCODE = "ilink/bot/get_bot_qrcode";
export const EP_GET_QRCODE_STATUS = "ilink/bot/get_qrcode_status";
export const EP_NOTIFY_START = "ilink/bot/msg/notifystart";
export const EP_NOTIFY_STOP = "ilink/bot/msg/notifystop";

/** `item_list[].type` */
export const ITEM_TEXT = 1;
export const ITEM_IMAGE = 2;
export const ITEM_VOICE = 3;
export const ITEM_FILE = 4;
export const ITEM_VIDEO = 5;

/** `msg.message_type`：1 = 用户发出，2 = bot 发出。 */
export const MESSAGE_TYPE_USER = 1;
export const MESSAGE_TYPE_BOT = 2;
/** `msg.message_state`：2 = FINISH（官方出站固定用这个值）。 */
export const MESSAGE_STATE_FINISH = 2;
/** `sendtyping.status`：1 = 正在输入，2 = 取消。必须成对发送。 */
export const TYPING_STATUS_START = 1;
export const TYPING_STATUS_STOP = 2;

/** `getuploadurl.media_type` */
export const UPLOAD_MEDIA_IMAGE = 1;
export const UPLOAD_MEDIA_VIDEO = 2;
export const UPLOAD_MEDIA_FILE = 3;
export const UPLOAD_MEDIA_VOICE = 4;

export interface ILinkBaseInfo {
  channel_version: string;
  bot_agent: string;
}

/** CDN 媒体引用：下载需要 `encrypt_query_param` + `aes_key`，上传成功回填 `encrypt_query_param`。 */
export interface ILinkCdnMedia {
  encrypt_query_param?: string;
  aes_key?: string;
  encrypt_type?: number;
  full_url?: string;
}

export interface ILinkTextItem {
  text?: string;
}

export interface ILinkImageItem {
  media?: ILinkCdnMedia;
  thumb_media?: ILinkCdnMedia;
  /** 图片的明文 AES key（hex）。入站解密优先用它，其次 `media.aes_key`。 */
  aeskey?: string;
  mid_size?: number;
  hd_size?: number;
}

export interface ILinkVoiceItem {
  media?: ILinkCdnMedia;
  encode_type?: number;
  bits_per_sample?: number;
  sample_rate?: number;
  playtime?: number;
  /** 语音转文字结果；有值时不必下载音频。 */
  text?: string;
}

export interface ILinkFileItem {
  media?: ILinkCdnMedia;
  file_name?: string;
  md5?: string;
  /** 明文字节数的十进制字符串（官方约定）。 */
  len?: string;
}

export interface ILinkRefMessage {
  title?: string;
  svr_id?: string;
  message_item?: ILinkMessageItem;
}

export interface ILinkMessageItem {
  type?: number;
  text_item?: ILinkTextItem;
  image_item?: ILinkImageItem;
  voice_item?: ILinkVoiceItem;
  file_item?: ILinkFileItem;
  msg_id?: string;
  is_completed?: boolean;
  create_time_ms?: number;
  ref_msg?: ILinkRefMessage;
}

/** getupdates 返回的单条消息。`message_type` 只有 1（用户）需要处理。 */
export interface ILinkInboundMessage {
  seq?: number;
  message_id?: string;
  from_user_id?: string;
  to_user_id?: string;
  create_time_ms?: number;
  message_type?: number;
  message_state?: number;
  /** 回复时必须原样回带的会话令牌。 */
  context_token?: string;
  /** 群聊相关字段；官方 `chatTypes=["direct"]` 只支持私聊，这里保留仅用于识别并拒绝。 */
  group_id?: string;
  session_id?: string;
  item_list?: ILinkMessageItem[];
}

export interface ILinkGetUpdatesResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: ILinkInboundMessage[];
  /** 不透明游标：非空时才覆盖本地值，空值必须保持旧游标。 */
  get_updates_buf?: string;
  /** 服务端建议的下一次长轮询超时；>0 时覆盖客户端默认值。 */
  longpolling_timeout_ms?: number;
}

export interface ILinkSendMessageResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  /** 服务端消息 ID（uint64 字符串，解析时需防精度丢失）。 */
  message_id?: string;
}

export interface ILinkGetConfigResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  typing_ticket?: string;
}

export interface ILinkQrCodeResponse {
  qrcode?: string;
  qrcode_img_content?: string;
}

export interface ILinkQrStatusResponse {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  baseurl?: string;
  redirect_host?: string;
}

/** 扫码状态机取值。官方源码里出现过的全部状态。 */
export type ILinkQrStatus =
  | "wait"
  | "scaned"
  | "need_verifycode"
  | "confirmed_but_need_verifycode"
  | "verify_code_blocked"
  | "expired"
  | "scaned_but_redirect"
  | "binded_redirect"
  | "confirmed";

/** 扫码成功后的凭证。 */
export interface ILinkCredentials {
  accountId: string;
  token: string;
  baseUrl: string;
  userId: string;
  savedAt: string;
}

/** 轮询游标：与官方 `<accountId>.sync.json` 同形，便于排查与互通。 */
export interface ILinkSyncState {
  get_updates_buf: string;
}

/** `context_token` 缓存：key 为 `${accountId}:${userId}`（等价官方 per-account-channel-peer 隔离）。 */
export type ILinkContextTokenMap = Record<string, string>;
