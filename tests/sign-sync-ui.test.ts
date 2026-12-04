// @vitest-environment happy-dom
/**
 * 手语同步的整页接线回归（真实 mountApp + 真实 DOM 事件链路）：
 * - 暂停状态下拖动 #range -> PlayerController.onRangeInput -> SignSyncController.seekToMain，
 *   手语 <video> 的 currentTime 必须停在原片所选时刻；
 * - 原片播放到一半才 player.loadSign() -> 就绪事件后自动对位 + play，
 *   rAF 循环里的漂移校正把滞后的手语片拉回 0.35s 容差内，占位自动撤下；
 * - 参考片 error -> 错误占位 + #toast 提示；原片播放/暂停/拖动不受影响；重试可恢复。
 *
 * happy-dom 的媒体元素不做真实解码、不会自发产生 loadeddata/error，
 * 因此用 Object.defineProperty 设置 readyState/error 并手动派发媒体事件，
 * rAF 打桩为手动帧泵，以便驱动 PlayerController.loop()。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { mountApp, type AppHandle } from '../src/main';

function makeCtxMock(): CanvasRenderingContext2D {
  return {
    setTransform: () => {},
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    arcTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
    fillText: () => {},
    measureText: () => ({ width: 120 }),
    setLineDash: () => {},
  } as unknown as CanvasRenderingContext2D;
}

describe('手语参考同步整页接线（happy-dom）', () => {
  let handle: AppHandle;
  let sign: HTMLVideoElement;
  let video: HTMLVideoElement;
  let range: HTMLInputElement;
  let placeholder: HTMLElement;
  let status: HTMLElement;
  let retryBtn: HTMLButtonElement;
  let pipBox: HTMLElement;
  let toastEl: HTMLElement;
  let playBtn: HTMLButtonElement;
  let nudgeBackBtn: HTMLButtonElement;
  let rafCb: ((t: number) => void) | null = null;

  const setReadyState = (el: HTMLVideoElement, n: number): void => {
    Object.defineProperty(el, 'readyState', { configurable: true, value: n });
  };
  const setCurrentTime = (el: HTMLVideoElement, t: number): void => {
    // 用可写数据属性覆盖 happy-dom 的原型存取器，使控制器的 seek 赋值生效并可读回
    Object.defineProperty(el, 'currentTime', { configurable: true, writable: true, value: t });
  };
  const setMediaError = (el: HTMLVideoElement, code: number | null): void => {
    Object.defineProperty(el, 'error', {
      configurable: true,
      value: code === null ? null : { code },
    });
  };
  const emit = (el: EventTarget, type: string): void => {
    el.dispatchEvent(new Event(type));
  };
  /** 驱动一帧 PlayerController.loop（其末尾会重新注册 rAF） */
  const stepFrame = (): void => {
    const cb = rafCb;
    rafCb = null;
    if (cb) cb(0);
  };
  const dragRangeTo = (value: number): void => {
    range.value = String(value);
    range.dispatchEvent(new Event('input', { bubbles: true }));
  };

  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => makeCtxMock()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    class ResizeObserverMock {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCb = cb;
      return 1;
    }) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as unknown as typeof cancelAnimationFrame;

    document.body.innerHTML = '<div id="app"></div>';
    const root = document.getElementById('app') as HTMLDivElement;
    handle = mountApp(root);

    video = handle.player.video;
    sign = document.getElementById('signVideo') as HTMLVideoElement;
    range = document.getElementById('range') as HTMLInputElement;
    placeholder = document.getElementById('pipPlaceholder') as HTMLElement;
    status = document.getElementById('pipSignStatus') as HTMLElement;
    retryBtn = document.getElementById('pipSignRetry') as HTMLButtonElement;
    pipBox = document.getElementById('pipBox') as HTMLElement;
    toastEl = document.getElementById('toast') as HTMLElement;
    playBtn = document.getElementById('playBtn') as HTMLButtonElement;
    nudgeBackBtn = document.getElementById('nudgeBackBtn') as HTMLButtonElement;

    // 载入内置示例原片（12s），走真实「示例按钮 + loadedmetadata」链路
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(video, 'duration', { configurable: true, value: 12 });
    (document.getElementById('emptySampleBtn') as HTMLButtonElement).click();
    emit(video, 'loadedmetadata');
    expect(handle.store.state.hasVideo).toBe(true);
  });

  it('暂停后拖进度：小窗手语帧立即停在原片所选时刻（缺陷 1 回归）', () => {
    // 手语参考加载中（尚未出帧）
    setReadyState(sign, 0);
    handle.player.loadSign('sign-paused-drag.mp4');
    expect(pipBox.dataset.signPhase).toBe('loading');

    // 模拟浏览器 loadeddata：参考片出帧，应对齐到原片当前 0s
    setReadyState(sign, 2);
    emit(sign, 'loadeddata');
    expect(pipBox.dataset.signPhase).toBe('ready');
    expect(placeholder.hidden).toBe(true);

    // 原片处于暂停（happy-dom 默认 paused=true），把进度条拖到 8.5s
    expect(video.paused).toBe(true);
    dragRangeTo(8.5);

    // 原片与手语片必须同处 8.5s —— 旧实现手语片停在 0s/旧动作
    expect(video.currentTime).toBeCloseTo(8.5, 2);
    expect(sign.currentTime).toBeCloseTo(8.5, 2);
    expect(pipBox.dataset.signPhase).toBe('ready');
    expect(sign.hidden).toBe(false);
    expect(placeholder.hidden).toBe(true);

    // 再点「−0.1s」微调（走 player.seek 路径）：两路一起到 8.4s
    nudgeBackBtn.click();
    expect(video.currentTime).toBeCloseTo(8.4, 2);
    expect(sign.currentTime).toBeCloseTo(8.4, 2);

    // rAF 帧兜底不会把它拉走
    stepFrame();
    expect(sign.currentTime).toBeCloseTo(8.4, 2);
  });

  it('播放到一半才载入手语参考：自动对位、自动跟播，漂移由帧循环校正（缺陷 2 回归）', async () => {
    handle.player.clearSign();
    expect(pipBox.dataset.signPhase).toBe('idle');

    // 原片已播到 6s 且正在播放
    video.currentTime = 6;
    await video.play();
    expect(video.paused).toBe(false);

    // 此时才载入手语参考；源刚指定、尚无帧 -> 先显示载入占位
    setReadyState(sign, 0);
    setMediaError(sign, null);
    handle.player.loadSign('sign-mid-playback.mp4');
    expect(pipBox.dataset.signPhase).toBe('loading');
    expect(placeholder.hidden).toBe(false);
    expect(placeholder.querySelector('.pip-placeholder-title')?.textContent).toContain('载入中');
    expect(status.textContent).toContain('同一条时间轴');
    expect(sign.hidden).toBe(true);

    // 参考片出帧：控制器应 seek 到 6s 并自动 play（旧实现只显示首帧、永不 play）
    setReadyState(sign, 2);
    emit(sign, 'loadeddata');
    // happy-dom 的 play() 会同步把 paused 翻为 false 并派发 play/playing
    expect(sign.paused).toBe(false);
    expect(sign.currentTime).toBeCloseTo(6, 2);

    // 对齐完成事件后占位撤下、视频露出
    emit(sign, 'seeked');
    expect(pipBox.dataset.signPhase).toBe('ready');
    expect(placeholder.hidden).toBe(true);
    expect(sign.hidden).toBe(false);

    // 模拟手语片滞后到 5.4s（时差 0.6 > 0.35），驱动一帧真实 PlayerController.loop
    setCurrentTime(sign, 5.4);
    stepFrame();
    expect(sign.currentTime).toBeCloseTo(6, 2); // 被帧循环校正回同一时间轴
    expect(pipBox.dataset.signPhase).toBe('stalled'); // 校正期间先显示占位
    expect(placeholder.hidden).toBe(false);

    // 下一帧已对齐且在播 -> 自动恢复跟播
    stepFrame();
    expect(pipBox.dataset.signPhase).toBe('ready');
    expect(placeholder.hidden).toBe(true);
  });

  it('参考片读不出：错误占位 + toast，原片播放/暂停/拖动照常，重试可恢复', () => {
    // 制造参考片加载失败
    setReadyState(sign, 0);
    handle.player.loadSign('broken-sign.mp4');
    setMediaError(sign, 4);
    emit(sign, 'error');

    expect(pipBox.dataset.signPhase).toBe('error');
    expect(placeholder.hidden).toBe(false);
    expect(placeholder.querySelector('.pip-placeholder-title')?.textContent).toBe('手语参考读不出');
    expect(status.textContent).toContain('H.264');
    expect(retryBtn.hidden).toBe(false);
    expect(sign.hidden).toBe(true);
    expect(toastEl.hidden).toBe(false);
    expect(toastEl.textContent).toContain('手语参考片读不出');

    // 原片暂停按钮仍可用（当前在播放态 -> 点一下暂停）
    playBtn.click();
    expect(video.paused).toBe(true);
    expect(playBtn.textContent).toBe('▶');

    // 错误态下拖动进度，原片照常跳转
    dragRangeTo(3);
    expect(video.currentTime).toBeCloseTo(3, 2);

    // 再点播放，原片恢复播放
    playBtn.click();
    expect(video.paused).toBe(false);
    expect(playBtn.textContent).toBe('⏸');

    // 点错误占位里的「重新载入」：重新走加载 -> 就绪 -> 对齐跟播
    setMediaError(sign, null);
    setReadyState(sign, 0);
    retryBtn.click();
    expect(pipBox.dataset.signPhase).toBe('loading');
    expect(retryBtn.hidden).toBe(true);

    setReadyState(sign, 2);
    emit(sign, 'loadeddata');
    emit(sign, 'seeked');
    expect(pipBox.dataset.signPhase).toBe('ready');
    expect(placeholder.hidden).toBe(true);
    expect(sign.hidden).toBe(false);
    expect(sign.currentTime).toBeCloseTo(3, 2);
  });
});
