import fs from "node:fs";
import { isIPv4 } from "node:net";
import { createHash, X509Certificate } from "node:crypto";
import { WebSocket } from "ws";

export type RelayConfig = { host: string; port: number; desktop: string; phone: string; certificate: string };

const INITIAL_RETRY_MS = 1_500;
const MAX_RETRY_MS = 30_000;
const RELAY_HEARTBEAT_MS = 25_000;
const WATCHDOG_MS = 65_000;

export function readRelayConfig(file: string): RelayConfig | undefined {
  if (!fs.existsSync(file)) return;
  const config: RelayConfig = JSON.parse(fs.readFileSync(file, "utf8"));
  const cert = new X509Certificate(config.certificate);
  if (!isIPv4(config.host) || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      !cert.checkIP(config.host) || ![config.phone, config.desktop].every(value => /^[A-Za-z0-9_-]{43}$/.test(value)) ||
      config.phone === config.desktop) throw Error("中继配置无效");
  return config;
}

export class MobileRelay {
  private control?: WebSocket;
  private retry?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private links = new Set<WebSocket>();
  private enabled = false;
  private delay = INITIAL_RETRY_MS;
  constructor(private config: RelayConfig, private accept: (socket: WebSocket) => void) {}
  get online(): boolean { return this.control?.readyState === WebSocket.OPEN; }
  async waitUntilOnline(): Promise<void> {
    const deadline = Date.now() + 8000;
    while (this.enabled && !this.online && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!this.online) throw Error("公网中继尚未连接，请检查网络后重试");
  }
  pairingUris(code: string): { uri: string; legacyUri: string } {
    const { host, port, phone, certificate } = this.config;
    if (!this.online) throw Error("中继尚未连接，请稍后刷新");
    const der = new X509Certificate(certificate).raw;
    const pin = createHash("sha256").update(der).digest("base64url");
    const base = `momentum://pair?h=${host}&p=${port}&c=${code}&r=${phone}`;
    return { uri: `${base}&pin=${pin}`, legacyUri: `${base}&cert=${der.toString("base64url")}` };
  }
  private socket(route: string): WebSocket {
    const { host, port, desktop, certificate } = this.config;
    const socket = new WebSocket(`wss://${host}:${port}/${route}`, {
      ca: certificate, rejectUnauthorized: true, handshakeTimeout: 8000, perMessageDeflate: false,
      maxPayload: 32 * 1024 * 1024, headers: { Authorization: "Bearer " + desktop },
    });
    socket.on("error", () => socket.terminate());
    return socket;
  }
  start(): void {
    if (this.enabled) return;
    this.enabled = true;
    this.dial();
  }
  private dial(): void {
    if (!this.enabled || this.control) return;
    this.retry = undefined;
    const control = this.control = this.socket("desktop");
    let openedAt = 0;
    let heartbeats = 0;
    control.once("open", () => {
      if (this.control !== control) return;
      openedAt = performance.now();
      this.watchdog = setTimeout(() => {
        if (this.control === control) control.terminate();
      }, WATCHDOG_MS);
    });
    control.on("ping", () => {
      if (this.control !== control || control.readyState !== WebSocket.OPEN) return;
      this.watchdog?.refresh();
      // 短暂握手成功后立即掉线仍计入退避。至少稳定两个中继心跳周期再恢复快速首重试。
      if (++heartbeats >= 2 && performance.now() - openedAt >= 2 * RELAY_HEARTBEAT_MS) {
        this.delay = INITIAL_RETRY_MS;
      }
    });
    control.on("message", raw => {
      const id = raw.toString();
      if (this.control !== control || control.readyState !== WebSocket.OPEN || !/^[a-f0-9-]{36}$/.test(id) || this.links.size >= 8) return;
      const socket = this.socket("bridge/" + id);
      this.links.add(socket);
      socket.once("open", () => {
        if (this.control === control && control.readyState === WebSocket.OPEN && this.links.has(socket)) this.accept(socket);
        else socket.terminate();
      });
      socket.once("close", () => this.links.delete(socket));
    });
    control.once("close", () => {
      if (this.control !== control) return;
      this.detach();
      this.retry = setTimeout(() => this.dial(), this.delay);
      this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
    });
  }

  // 先取消旧控制连接的所有权，释放桥接名额，不等各个 socket 异步上报 close。
  private detach(): void {
    this.control = undefined;
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
    for (const link of this.links) link.terminate();
    this.links.clear();
  }

  stop(): void {
    this.enabled = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.delay = INITIAL_RETRY_MS;
    const control = this.control;
    this.detach();
    control?.terminate();
  }
}
