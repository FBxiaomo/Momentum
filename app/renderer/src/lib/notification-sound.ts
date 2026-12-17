import type { NotificationSound } from "@shared/notifications";

/**
 * 通知提示音（Web Audio 合成，零音频文件依赖）。
 *
 * 为什么不用 mp3/wav：Electron 打包后渲染层资源路径会变，多一份二进制就多一处丢资源/解码失败的可能。
 * 这里只存音色 id，声音在渲染层现场合成——频率、包络、泛音都在下面这张表里。
 */

/** 一个音符：频率（Hz）、起始偏移、时长、峰值音量、波形与泛音 */
interface Note {
  frequency: number;
  startMs: number;
  durationMs: number;
  peak: number;
  wave: OscillatorType;
  /** 叠加的泛音：频率倍数与相对音量（让音色不至于干瘪） */
  harmonic?: { ratio: number; level: number };
}

/** 音色：音符表 + 整体音量 / 起音时间 / 低通截止 */
interface Voice {
  notes: Note[];
  gain: number;
  attackMs: number;
  cutoffHz: number;
}

const VOICES: Record<Exclude<NotificationSound, "none">, Voice> = {
  /** 默认：两音上行（A5 → E6），圆润的五度跳进 */
  default: {
    gain: 0.22,
    attackMs: 8,
    cutoffHz: 5200,
    notes: [
      { frequency: 880, startMs: 0, durationMs: 200, peak: 0.7, wave: "sine", harmonic: { ratio: 2, level: 0.22 } },
      { frequency: 1318.51, startMs: 110, durationMs: 320, peak: 0.85, wave: "sine", harmonic: { ratio: 2, level: 0.18 } },
    ],
  },
  /** 清脆：E 大三和弦快速琶音（E6 → G#6 → B6），三角波短促干净 */
  crisp: {
    gain: 0.15,
    attackMs: 4,
    cutoffHz: 8200,
    notes: [
      { frequency: 1318.51, startMs: 0, durationMs: 110, peak: 0.8, wave: "triangle" },
      { frequency: 1661.22, startMs: 70, durationMs: 120, peak: 0.75, wave: "triangle" },
      { frequency: 1975.53, startMs: 140, durationMs: 260, peak: 0.9, wave: "triangle", harmonic: { ratio: 2, level: 0.12 } },
    ],
  },
  /** 柔和：低八度的 G5 → D5，慢起音、低通压住高频 */
  soft: {
    gain: 0.2,
    attackMs: 55,
    cutoffHz: 2100,
    notes: [
      { frequency: 783.99, startMs: 0, durationMs: 420, peak: 0.6, wave: "sine", harmonic: { ratio: 2, level: 0.1 } },
      { frequency: 587.33, startMs: 130, durationMs: 560, peak: 0.7, wave: "sine", harmonic: { ratio: 2, level: 0.08 } },
    ],
  },
};

/** 连续触发的最小间隔：同一瞬间的多个标记（回合结束 + 权限确认等）不叠加成爆音 */
export const NOTIFICATION_SOUND_MIN_INTERVAL_MS = 500;

let context: AudioContext | undefined;
let lastPlayedAt = 0;

function audioContext(): AudioContext | undefined {
  if (context) return context;
  if (typeof window === "undefined") return undefined;
  const Ctor = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return undefined;
  try {
    context = new Ctor();
  } catch {
    return undefined;
  }
  return context;
}

function schedule(ctx: AudioContext, voice: Voice): void {
  const startAt = ctx.currentTime + 0.02;
  const master = ctx.createGain();
  master.gain.value = voice.gain;
  master.connect(ctx.destination);
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = voice.cutoffHz;
  filter.connect(master);
  const attack = voice.attackMs / 1000;
  for (const note of voice.notes) {
    const begin = startAt + note.startMs / 1000;
    const end = begin + note.durationMs / 1000;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0.0001, begin);
    envelope.gain.linearRampToValueAtTime(note.peak, begin + Math.min(attack, note.durationMs / 1000));
    // 指数衰减到近零：比线性更接近真实拨弦/打击的自然收尾
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    envelope.connect(filter);
    const oscillators = [
      { frequency: note.frequency, level: 1 },
      ...(note.harmonic ? [{ frequency: note.frequency * note.harmonic.ratio, level: note.harmonic.level }] : []),
    ].map(({ frequency, level }) => {
      const osc = ctx.createOscillator();
      osc.type = note.wave;
      osc.frequency.value = frequency;
      const gain = ctx.createGain();
      gain.gain.value = level;
      osc.connect(gain);
      gain.connect(envelope);
      osc.start(begin);
      osc.stop(end + 0.02);
      return osc;
    });
    // 播完断开节点，避免长会话里音频图越积越多
    oscillators[oscillators.length - 1]!.onended = () => {
      for (const osc of oscillators) osc.disconnect();
      envelope.disconnect();
    };
  }
}

function play(sound: NotificationSound, force: boolean): boolean {
  if (sound === "none") return false;
  const voice = VOICES[sound];
  if (!voice) return false;
  const now = Date.now();
  if (!force && now - lastPlayedAt < NOTIFICATION_SOUND_MIN_INTERVAL_MS) return false;
  const ctx = audioContext();
  if (!ctx) return false;
  lastPlayedAt = now;
  try {
    if (ctx.state === "suspended") {
      // 音频设备就绪前建出的上下文处于 suspended：恢复后再排音；失败也静默，不让提示音拖垮业务
      void ctx.resume().then(() => schedule(ctx, voice)).catch(() => {});
    } else {
      schedule(ctx, voice);
    }
  } catch {
    return false;
  }
  return true;
}

/**
 * 播放通知提示音（业务侧调用，500ms 内重复触发会被丢弃）。
 *
 * 用 Web Audio 而不是 `<audio>`：不受自动播放策略与后台页面播放暂停的影响，
 * 窗口失焦、最小化到托盘时同样出声。
 */
export function playNotificationSound(sound: NotificationSound): boolean {
  return play(sound, false);
}

/** 试听：设置页切换音色时立即出声，不受 500ms 去抖限制（否则连续换档会听不到） */
export function previewNotificationSound(sound: NotificationSound): boolean {
  return play(sound, true);
}
