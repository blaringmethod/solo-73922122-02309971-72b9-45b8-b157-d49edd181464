/**
 * 手语参考片与原片的单时间轴同步控制器。
 *
 * 约定：两段 MP4 共用同一条时间轴（参考片 t 时刻的手语动作 = 原片 t 时刻的画面），
 * 因此同步目标就是原片的 currentTime，不做偏移/变速映射。
 *
 * 状态机（phase）：
 * - idle    未载入手语参考：小窗显示「位置预览」占位（排法框本身）。
 * - loading 已指定参考源、尚未拿到可解码帧：显示「载入中」占位，小窗视频隐藏。
 * - stalled 曾就绪但当前跟不上（缓冲掉帧 / 播放态被暂停 / 时差超阈正在校正）：
 *           先显示占位，对齐并恢复跟播后自动切回视频。
 * - ready   参考片有帧、时间差在容差内且（播放态）正在跟播：显示视频、隐藏占位。
 * - error   参考片读不出（网络/解码/不支持的编码）：显示错误占位与重试按钮，
 *           并通过 onError 通知外层弹 toast；原片不受影响。
 *
 * 同步规则：
 * - 暂停态：任何显式跳转（拖进度/微调/定位/重启）都立即把参考片 seek 到同一时刻；
 *   rAF 兜底用 PAUSED_ALIGN_EPS  tight 对齐，保证「暂停拖动后小窗停在所选帧」。
 * - 播放态：每帧检查 |sign.t - main.t|，超过 PLAY_DRIFT_LIMIT(0.35s) 才硬 seek 校正，
 *   校正期间进入 stalled 占位；参考片意外暂停时立即 play() 拉起。
 * - 载入中途（原片已在播放）：loadeddata/canplay 一到就先 seek 到原片当前时刻再 play，
 *   避免小窗停在参考片 0 秒或「有画面但不动」。
 *
 * 该类只依赖 HTMLVideoElement 的标准媒体面与一个极简视图接口，
 * 因此可用手写假媒体在 Vitest（node 环境）里做确定性单测。
 */
import { clamp } from './format';

/** 播放中允许的两路时差上限（秒）；超过即校正 */
export const PLAY_DRIFT_LIMIT = 0.35;
/** 暂停态 rAF 兜底重对齐阈值（约 1~2 帧） */
export const PAUSED_ALIGN_EPS = 0.05;
/** HTMLMediaElement.HAVE_CURRENT_DATA */
const HAVE_CURRENT_DATA = 2;
/** MediaError.code 取值（直接用数值，避免测试/非 DOM 环境缺少 MediaError 全局） */
const MEDIA_ERR_ABORTED = 1;
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

export type SignSyncPhase = 'idle' | 'loading' | 'stalled' | 'ready' | 'error';

export interface SignSyncView {
  /** 小窗容器（用于挂 data-sign-phase 与状态 class，便于测试/样式） */
  box: HTMLElement;
  /** 手语参考 <video> */
  video: HTMLVideoElement;
  /** 占位层（无参考/未就绪/跟不上/出错时显示） */
  placeholder: HTMLElement;
  /** 占位主标题（随状态改写） */
  title: HTMLElement;
  /** 占位副标题/状态说明 */
  status: HTMLElement;
  /** 错误态的「重新载入」按钮 */
  retry: HTMLButtonElement;
}

export interface SignSyncHooks {
  /** 参考片加载/解码失败时回调（用于页面 toast 等）；每次载入最多通知一次 */
  onError?: (message: string) => void;
}

const IDLE_TITLE = '手语小窗（位置预览）';
const LOADING_TITLE = '手语参考载入中…';
const STALL_TITLE = '手语画面对齐中…';
const ERROR_TITLE = '手语参考读不出';

export class SignSyncController {
  private main: HTMLVideoElement;
  private sign: HTMLVideoElement;
  private view: SignSyncView;
  private hooks: SignSyncHooks;

  private url: string | null = null;
  private phaseValue: SignSyncPhase = 'idle';
  /** 原片当前时间（同步目标），由 seekToMain / tick 持续更新 */
  private targetTime = 0;
  private mainPlaying: boolean;
  /** 参考片是否曾经达到 HAVE_CURRENT_DATA（区分首次载入与播放中缓冲） */
  private everHadFrame = false;
  private stallReason = '';
  private errorMessage = '';
  private errorNotified = false;
  private destroyed = false;

  private readonly handlers: Array<{ type: string; fn: EventListener }> = [];

  constructor(main: HTMLVideoElement, view: SignSyncView, hooks: SignSyncHooks = {}) {
    this.main = main;
    this.sign = view.video;
    this.view = view;
    this.hooks = hooks;
    this.mainPlaying = !main.paused;
    this.targetTime = this.finiteTime(main.currentTime);

    this.bind('loadstart', () => this.onLoadStart());
    this.bind('loadeddata', () => this.onReadyEvent());
    this.bind('canplay', () => this.onReadyEvent());
    this.bind('playing', () => this.reconcile());
    this.bind('seeked', () => this.reconcile());
    this.bind('waiting', () => {
      if (this.url && this.everHadFrame) this.enterStalled('参考画面缓冲中，正在等待数据…');
    });
    this.bind('stalled', () => {
      if (this.url && this.everHadFrame) this.enterStalled('参考画面加载停滞，正在重新对齐…');
    });
    this.bind('error', () => this.onMediaError());
    this.view.retry.addEventListener('click', this.onRetryClick);

    this.render();
  }

  /** 当前阶段（测试与调试用） */
  get phaseName(): SignSyncPhase {
    return this.phaseValue;
  }

  /** 当前同步目标时间（秒，测试用） */
  get target(): number {
    return this.targetTime;
  }

  /** 载入新的手语参考片；与原片共用同一时间轴 */
  load(url: string): void {
    if (this.destroyed) return;
    this.url = url;
    this.errorNotified = false;
    this.everHadFrame = false;
    this.stallReason = '';
    this.errorMessage = '';
    this.targetTime = this.finiteTime(this.main.currentTime);

    this.setPhase('loading');
    this.sign.hidden = true;
    // 重新指定源并触发资源选择；即使浏览器对相同 URL 也会重新走加载流程
    this.sign.src = url;
    try {
      this.sign.load();
    } catch {
      // 个别环境 load() 抛异常时，src 赋值本身通常已触发加载；交给事件/tick 收敛
    }
    // 缓存命中或测试桩可能在赋值后立刻已有数据，主动评估一次
    this.reconcile();
  }

  /** 移除参考片，回到纯位置占位；原片不受影响 */
  clear(): void {
    if (this.destroyed) return;
    this.url = null;
    this.everHadFrame = false;
    this.stallReason = '';
    this.errorMessage = '';
    this.errorNotified = false;
    try {
      this.sign.pause();
    } catch {
      /* ignore */
    }
    this.sign.removeAttribute('src');
    try {
      this.sign.load();
    } catch {
      /* ignore */
    }
    this.sign.hidden = true;
    this.setPhase('idle');
  }

  /** 错误占位上的「重新载入」 */
  retry(): void {
    if (this.url) this.load(this.url);
  }

  /**
   * 原片发生显式跳转（进度 input、seek/nudge、定位、重启）。
   * 暂停拖动的核心修复点：立刻把参考片带到同一时刻。
   */
  seekToMain(time: number): void {
    if (this.destroyed) return;
    this.targetTime = this.finiteTime(time);
    if (!this.url) return;
    // 载入中：只记录目标，loadeddata 后会按最新目标对齐
    if (this.phaseValue === 'loading' && !this.hasFrame()) return;
    this.alignNow();
  }

  /** 原片 play/pause/ended 事件的即时通知（rAF tick 之外的低延迟路径） */
  onMainPlayState(playing: boolean): void {
    if (this.destroyed) return;
    this.mainPlaying = playing;
    this.targetTime = this.finiteTime(this.main.currentTime);
    if (!this.url) return;
    if (!playing) {
      // 原片暂停：参考片立即暂停在同一时刻，不继续走
      try {
        if (!this.sign.paused) this.sign.pause();
      } catch {
        /* ignore */
      }
      this.alignNow();
    } else {
      this.reconcile();
    }
  }

  /**
   * rAF 每帧驱动：用原片当前时间维持单时间轴同步。
   * @param mainTime 原片 currentTime
   * @param mainPlaying 原片是否未暂停
   */
  tick(mainTime: number, mainPlaying: boolean): void {
    if (this.destroyed) return;
    this.targetTime = this.finiteTime(mainTime);
    this.mainPlaying = mainPlaying;
    if (!this.url) return;
    this.reconcile();
  }

  destroy(): void {
    this.destroyed = true;
    for (const { type, fn } of this.handlers) this.sign.removeEventListener(type, fn);
    this.handlers.length = 0;
    this.view.retry.removeEventListener('click', this.onRetryClick);
  }

  // ---- 内部实现 ----

  private bind(type: string, fn: EventListener): void {
    this.sign.addEventListener(type, fn);
    this.handlers.push({ type, fn });
  }

  private readonly onRetryClick = (): void => {
    this.retry();
  };

  private onLoadStart(): void {
    if (!this.url) return;
    // 新一次加载开始：回到载入占位（若此前是 error/stalled）
    if (this.phaseValue !== 'loading') this.setPhase('loading');
  }

  private onReadyEvent(): void {
    if (!this.url) return;
    if (this.hasFrame()) this.everHadFrame = true;
    this.reconcile();
  }

  private onMediaError(): void {
    if (!this.url) return;
    const err = this.sign.error;
    let reason: string;
    if (err) {
      reason =
        err.code === MEDIA_ERR_NETWORK
          ? '网络或文件读取失败'
          : err.code === MEDIA_ERR_DECODE
            ? '视频解码失败（编码可能不受支持）'
            : err.code === MEDIA_ERR_SRC_NOT_SUPPORTED
              ? '浏览器不支持该 MP4 的编码或文件不是有效视频'
              : err.code === MEDIA_ERR_ABORTED
                ? '加载被中止'
                : `媒体错误（代码 ${err.code}）`;
    } else {
      reason = '无法解码该文件';
    }
    // 小窗占位里用精简文案；完整说明走 onError -> 页面 toast
    this.errorMessage = `${reason}。请换 H.264 编码的 MP4 重试，或移除后重新选择；原片播放不受影响。`;
    const detail = `手语参考片读不出：${reason}。请改用 H.264 + AAC 的 MP4 后重新载入；原片播放、暂停和拖动均不受影响。`;
    this.setPhase('error');
    if (!this.errorNotified) {
      this.errorNotified = true;
      this.hooks.onError?.(detail);
    }
  }

  /** 依据媒体现状与目标时间，决定阶段并执行 seek/play */
  private reconcile(): void {
    if (this.destroyed || !this.url) {
      if (this.phaseValue !== 'idle') this.setPhase('idle');
      return;
    }
    if (this.phaseValue === 'error') return; // 错误态需用户重试/移除

    if (this.sign.error) {
      this.onMediaError();
      return;
    }

    const hasFrame = this.hasFrame();
    if (!this.everHadFrame && !hasFrame) {
      this.setPhase('loading');
      return;
    }
    if (hasFrame) this.everHadFrame = true;

    const t = this.targetTime;

    // ---- 暂停态：停在目标帧；拖动过程中保持视频可见，不闪占位 ----
    if (!this.mainPlaying) {
      try {
        if (!this.sign.paused) this.sign.pause();
      } catch {
        /* ignore */
      }
      if (hasFrame && !this.sign.seeking && Math.abs(this.sign.currentTime - t) > PAUSED_ALIGN_EPS) {
        this.seekSign(t);
      }
      this.setPhase('ready');
      return;
    }

    // ---- 播放态 ----
    if (!hasFrame) {
      this.enterStalled('手语参考画面尚未就绪，正在等待数据…');
      return;
    }

    // 参考片被暂停（典型：播放中途才载入，loadeddata 后没人拉起 play）
    if (this.sign.paused) {
      this.playSign();
      // play() 是异步的，paused 状态可能下一帧才翻转；先显示对齐占位
      this.enterStalled('正在启动手语跟播…');
      return;
    }

    if (this.sign.seeking) {
      this.enterStalled('正在对齐手语时间轴…');
      return;
    }

    const drift = Math.abs(this.sign.currentTime - t);
    if (drift > PLAY_DRIFT_LIMIT) {
      this.seekSign(t);
      this.enterStalled(`两路时差 ${drift.toFixed(2)}s，正在校正到同一时间轴…`);
      return;
    }

    this.stallReason = '';
    this.setPhase('ready');
  }

  /** 显式跳转后的立即对齐（不经过阶段判断的包装） */
  private alignNow(): void {
    if (!this.url || this.phaseValue === 'error') return;
    if (!this.hasFrame()) {
      this.setPhase('loading');
      return;
    }
    this.everHadFrame = true;
    this.reconcile();
  }

  private seekSign(target: number): void {
    const max = Number.isFinite(this.sign.duration) && this.sign.duration > 0 ? this.sign.duration : target;
    const t = clamp(target, 0, max);
    try {
      this.sign.currentTime = t;
    } catch {
      // 某些环境在 metadata 前拒绝写 currentTime；下一帧 tick 会重试
    }
  }

  private playSign(): void {
    try {
      const p = this.sign.play();
      if (p && typeof (p as Promise<void>).catch === 'function') {
        (p as Promise<void>).catch(() => {
          // 自动播放策略或解码暂不可用：下一帧 reconcile 会重试；占位保持提示
        });
      }
    } catch {
      /* 下一帧重试 */
    }
  }

  private hasFrame(): boolean {
    return this.sign.readyState >= HAVE_CURRENT_DATA;
  }

  private finiteTime(v: number): number {
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  private enterStalled(reason: string): void {
    this.stallReason = reason;
    if (this.phaseValue !== 'stalled') this.setPhase('stalled');
    else this.render(); // 原因文案可能变化
  }

  private setPhase(next: SignSyncPhase): void {
    this.phaseValue = next;
    this.render();
  }

  /** 把阶段映射到 DOM：视频/占位显隐、文案、状态 class、data 属性 */
  private render(): void {
    const { video, placeholder, title, status, retry, box } = this.view;
    box.dataset.signPhase = this.phaseValue;
    placeholder.classList.toggle('is-sign-loading', this.phaseValue === 'loading');
    placeholder.classList.toggle('is-sign-stalled', this.phaseValue === 'stalled');
    placeholder.classList.toggle('is-sign-error', this.phaseValue === 'error');

    switch (this.phaseValue) {
      case 'idle':
        video.hidden = true;
        placeholder.hidden = false;
        title.textContent = IDLE_TITLE;
        status.textContent = '';
        status.hidden = true;
        retry.hidden = true;
        break;
      case 'loading':
        video.hidden = true;
        placeholder.hidden = false;
        title.textContent = LOADING_TITLE;
        status.textContent = '正在读取参考片，将与原片共用同一条时间轴';
        status.hidden = false;
        retry.hidden = true;
        break;
      case 'stalled':
        video.hidden = true;
        placeholder.hidden = false;
        title.textContent = STALL_TITLE;
        status.textContent = this.stallReason || '参考画面暂时跟不上，对齐后自动跟播';
        status.hidden = false;
        retry.hidden = true;
        break;
      case 'error':
        video.hidden = true;
        placeholder.hidden = false;
        title.textContent = ERROR_TITLE;
        status.textContent = this.errorMessage;
        status.hidden = false;
        retry.hidden = false;
        break;
      case 'ready':
        // 对齐且健康：露出真实手语画面，占位整体撤下
        video.hidden = false;
        placeholder.hidden = true;
        break;
    }
  }
}
