import fs from "node:fs";
import { isIPv4 } from "node:net";
import { createHash, X509Certificate } from "node:crypto";
import { WebSocket } from "ws";

export type RelayConfig = { host: string; port: number; desktop: string; phone: string; certificate: string };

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
  private links = new Set<WebSocket>();
  private enabled = false;
  private delay = 1500;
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
    if (!this.enabled) return;
    const control = this.control = this.socket("desktop");
    let seen = Date.now();
    const watchdog = setInterval(() => { if (Date.now() - seen > 65000) control.terminate(); }, 15000);
    control.on("ping", () => { seen = Date.now(); });
    control.on("open", () => { this.delay = 1500; });
    control.on("message", raw => {
      const id = raw.toString();
      if (!this.enabled || this.control !== control || !/^[a-f0-9-]{36}$/.test(id) || this.links.size >= 8) return;
      const socket = this.socket("bridge/" + id);
      this.links.add(socket);
      socket.once("open", () => {
        if (this.enabled && this.control === control) this.accept(socket);
        else socket.terminate();
      });
      socket.once("close", () => this.links.delete(socket));
    });
    control.once("close", () => {
      clearInterval(watchdog);
      if (!this.enabled || this.control !== control) return;
      for (const link of this.links) link.terminate();
      this.retry = setTimeout(() => this.dial(), this.delay);
      this.delay = Math.min(this.delay * 2, 30000);
    });
  }
  stop(): void {
    this.enabled = false;
    clearTimeout(this.retry);
    this.control?.terminate();
    this.control = undefined;
    for (const link of this.links) link.terminate();
    this.links.clear();
  }
}
