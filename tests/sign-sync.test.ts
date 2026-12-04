/**
 * SignSyncController 确定性单测（node 环境 + 手写假媒体，无真实解码）。
 * 覆盖两条任务主线的状态机：
 *  1) 暂停后拖动进度 -> 参考片立即 seek 到原片所选时刻的手语帧；
 *  2) 原片播放到一半才载入参考 -> 就绪即对位并自动 play，漂移超 0.35s 校正；
 * 以及未就绪/跟不上占位、读不出错误占位+重试+toast、清除与销毁。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  SignSyncController,
  PLAY_DRIFT_LIMIT,
  type SignSyncView,
} from '../src/signSync';

class FakeClassList {
  private classes = new Set<string>();
  toggle(name: string, force?: boolean): void {
    const on = force ?? !this.classes.has(name);
    if (on) this.classes.add(name);
    else this.classes.delete(name);
  }
  contains(name: string): boolean {
    return this.classes.has(name);
  }
}

class FakeEl extends EventTarget {
  hidden = false;
  textContent = '';
  readonly classList = new FakeClassList();
  readonly dataset: Record<string, string> = {};
}

class FakeMedia extends EventTarget {
  private _time = 0;
  hidden = false;
  duration = 12;
  paused = true;
  readyState = 0;
  seeking = false;
  src = '';
  error: { code: number } | null = null;
  readonly seekLog: number[] = [];
  playCalls = 0;
  pauseCalls = 0;
  loadCalls = 0;
  removedAttributes: string[] = [];
  private listeners = new Map<string, number>();

  get currentTime(): number {
    return this._time;
  }
  set currentTime(v: number) {
    this._time = v;
    this.seekLog.push(v);
  }

  override addEventListener(type: string, fn: EventListenerOrEventListenerObject): void {
    super.addEventListener(type, fn);
    this.listeners.set(type, (this.listeners.get(type) ?? 0) + 1);
  }
  override removeEventListener(type: string, fn: EventListenerOrEventListenerObject): void {
    super.removeEventListener(type, fn);
    this.listeners.set(type, Math.max(0, (this.listeners.get(type) ?? 1) - 1));
  }
  listenerCount(type: string): number {
    return this.listeners.get(type) ?? 0;
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }
  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  load(): void {
    this.loadCalls += 1;
    this.dispatchEvent(new Event('emptied'));
  }
  removeAttribute(name: string): void {
    this.removedAttributes.push(name);
  }
  emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

interface Harness {
  main: FakeMedia;
  sign: FakeMedia;
  box: FakeEl;
  placeholder: FakeEl;
  title: FakeEl;
  status: FakeEl;
  retry: FakeEl;
  onError: ReturnType<typeof vi.fn>;
  c: SignSyncController;
}

function makeHarness(opts: { mainTime?: number; mainPaused?: boolean } = {}): Harness {
  const main = new FakeMedia();
  main.currentTime = opts.mainTime ?? 0; // 经 setter 写入后备 _time
  main.paused = opts.mainPaused ?? true;

  const sign = new FakeMedia();
  const box = new FakeEl();
  const placeholder = new FakeEl();
  const title = new FakeEl();
  const status = new FakeEl();
  const retry = new FakeEl();
  const onError = vi.fn();

  const view: SignSyncView = {
    box: box as unknown as HTMLElement,
    video: sign as unknown as HTMLVideoElement,
    placeholder: placeholder as unknown as HTMLElement,
    title: title as unknown as HTMLElement,
    status: status as unknown as HTMLElement,
    retry: retry as unknown as HTMLButtonElement,
  };
  const c = new SignSyncController(main as unknown as HTMLVideoElement, view, { onError });
  return { main, sign, box, placeholder, title, status, retry, onError, c };
}

/** 模拟参考片加载完成：readyState=2 并派发 loadeddata（真实浏览器的就绪序列） */
function signReady(h: Harness, time?: number): void {
  h.sign.readyState = 2;
  if (time !== undefined) (h.sign as unknown as { _time: number })._time = time;
  h.sign.emit('loadeddata');
}

describe('SignSyncController 初始/空态', () => {
  it('未载入手语参考时显示位置预览占位，视频隐藏', () => {
    const h = makeHarness();
    expect(h.c.phaseName).toBe('idle');
    expect(h.box.dataset.signPhase).toBe('idle');
    expect(h.placeholder.hidden).toBe(false);
    expect(h.title.textContent).toBe('手语小窗（位置预览）');
    expect(h.status.hidden).toBe(true);
    expect(h.retry.hidden).toBe(true);
    expect(h.sign.hidden).toBe(true);
  });
});

describe('暂停后拖动进度（任务缺陷 1）', () => {
  it('载入中拖动只记录目标，就绪后对齐到最新时刻', () => {
    const h = makeHarness({ mainTime: 0, mainPaused: true });
    h.c.load('ref.mp4');
    expect(h.c.phaseName).toBe('loading');
    expect(h.placeholder.hidden).toBe(false);
    expect(h.title.textContent).toBe('手语参考载入中…');
    expect(h.status.textContent).toContain('同一条时间轴');
    expect(h.sign.hidden).toBe(true);
    expect(h.sign.src).toBe('ref.mp4');

    // 载入过程中用户把进度拖到 6.5s
    h.c.seekToMain(6.5);
    expect(h.c.target).toBe(6.5);
    expect(h.c.phaseName).toBe('loading'); // 尚未就绪，不强行 seek

    // 参考片终于出帧：必须直接落到 6.5s 的手语帧
    signReady(h);
    expect(h.sign.currentTime).toBeCloseTo(6.5, 6);
    expect(h.c.phaseName).toBe('ready');
    expect(h.placeholder.hidden).toBe(true);
    expect(h.sign.hidden).toBe(false);
  });

  it('已就绪后暂停拖动：每次跳转立即把参考片带到同一时刻，且保持视频可见', () => {
    const h = makeHarness({ mainTime: 0 });
    h.c.load('ref.mp4');
    signReady(h, 0);
    expect(h.c.phaseName).toBe('ready');

    h.c.seekToMain(3.25);
    expect(h.sign.currentTime).toBeCloseTo(3.25, 6);
    expect(h.c.phaseName).toBe('ready'); // 暂停拖动不闪占位
    expect(h.placeholder.hidden).toBe(true);

    h.c.seekToMain(11.9);
    expect(h.sign.currentTime).toBeCloseTo(11.9, 6);

    // 超出参考片时长时夹紧到 duration（12s）
    h.c.seekToMain(99);
    expect(h.sign.currentTime).toBe(12);
  });

  it('rAF 兜底：暂停态参考片落后超过 0.05s 会重新对位', () => {
    const h = makeHarness({ mainTime: 5 });
    h.c.load('ref.mp4');
    signReady(h, 5);
    expect(h.sign.currentTime).toBe(5);

    // 模拟参考片停在旧帧 4.8（主片在 5）
    (h.sign as unknown as { _time: number })._time = 4.8;
    h.c.tick(5, false);
    expect(h.sign.currentTime).toBeCloseTo(5, 6);
    expect(h.c.phaseName).toBe('ready');
  });
});

describe('播放中途载入手语参考（任务缺陷 2）', () => {
  it('原片播放到 6s 才载入：就绪即 seek 到 6s 并自动 play，对齐后隐藏占位跟播', () => {
    const h = makeHarness({ mainTime: 6, mainPaused: false });
    h.c.load('mid-ref.mp4');
    expect(h.c.phaseName).toBe('loading');

    // 参考片首次出帧（此时它自身还停在 0s、处于 paused）
    signReady(h, 0);
    expect(h.sign.playCalls).toBe(1); // 关键：必须有人拉起播放
    expect(h.sign.paused).toBe(false);
    expect(h.sign.currentTime).toBeCloseTo(6, 6); // 关键：不能停在 0s 旧动作
    // seek/启动完成前先显示对齐占位
    expect(h.c.phaseName).toBe('stalled');
    expect(h.placeholder.hidden).toBe(false);
    expect(h.sign.hidden).toBe(true);

    // 浏览器 seeked + playing 稳定后 -> 对齐跟播
    h.sign.emit('seeked');
    expect(h.c.phaseName).toBe('ready');
    expect(h.placeholder.hidden).toBe(true);
    expect(h.sign.hidden).toBe(false);
  });

  it('播放中时差超过 0.35s 触发校正，校正期间显示占位，对齐后自动恢复', () => {
    const h = makeHarness({ mainTime: 10, mainPaused: false });
    h.c.load('ref.mp4');
    signReady(h, 10);
    h.sign.emit('seeked');
    expect(h.c.phaseName).toBe('ready');

    // 主片走到 10.6，参考片卡在 10.2（差 0.4 > 0.35）
    (h.main as unknown as { _time: number })._time = 10.6;
    (h.sign as unknown as { _time: number })._time = 10.2;
    h.sign.seekLog.length = 0;
    h.c.tick(10.6, true);

    expect(h.sign.currentTime).toBeCloseTo(10.6, 6); // 硬校正到同一时间轴
    expect(h.sign.seekLog).toEqual([10.6]);
    expect(h.c.phaseName).toBe('stalled');
    expect(h.placeholder.hidden).toBe(false);
    expect(h.status.textContent).toContain('时差');

    // 下一帧两路已对齐且在播放 -> 恢复视频跟播
    h.c.tick(10.6, true);
    expect(h.c.phaseName).toBe('ready');
    expect(h.placeholder.hidden).toBe(true);
  });

  it('时差恰好 0.35s 不做校正（容差边界）', () => {
    const h = makeHarness({ mainTime: 10, mainPaused: false });
    h.c.load('ref.mp4');
    signReady(h, 10);
    h.sign.emit('seeked');

    (h.sign as unknown as { _time: number })._time = 10 - PLAY_DRIFT_LIMIT;
    h.sign.seekLog.length = 0;
    h.c.tick(10, true);
    expect(h.sign.seekLog).toEqual([]);
    expect(h.c.phaseName).toBe('ready');
  });

  it('播放中缓冲掉帧（readyState<2）先显示占位，恢复后自动跟播', () => {
    const h = makeHarness({ mainTime: 4, mainPaused: false });
    h.c.load('ref.mp4');
    signReady(h, 4);
    h.sign.emit('seeked');
    expect(h.c.phaseName).toBe('ready');

    h.sign.readyState = 1; // HAVE_METADATA：数据跟不上
    h.c.tick(4, true);
    expect(h.c.phaseName).toBe('stalled');
    expect(h.placeholder.hidden).toBe(false);

    h.sign.readyState = 2;
    h.c.tick(4, true);
    expect(h.c.phaseName).toBe('ready');
    expect(h.placeholder.hidden).toBe(true);
  });

  it('主片暂停事件立即暂停参考片；恢复播放事件重新拉起', () => {
    const h = makeHarness({ mainTime: 2, mainPaused: false });
    h.c.load('ref.mp4');
    signReady(h, 2);
    h.sign.emit('seeked');
    const pauseCallsBefore = h.sign.pauseCalls;

    h.c.onMainPlayState(false);
    expect(h.sign.pauseCalls).toBe(pauseCallsBefore + 1);
    expect(h.sign.paused).toBe(true);
    expect(h.c.phaseName).toBe('ready'); // 暂停态保持帧画面

    h.c.onMainPlayState(true);
    expect(h.sign.playCalls).toBeGreaterThanOrEqual(2); // 首次载入 1 次 + 恢复 1 次
  });
});

describe('参考片读不出 / 移除 / 销毁', () => {
  it('error 事件 -> 错误占位 + 文案 + 重试按钮 + onError 只通知一次', () => {
    const h = makeHarness();
    h.c.load('broken.mp4');
    h.sign.error = { code: 4 }; // MEDIA_ERR_SRC_NOT_SUPPORTED
    h.sign.emit('error');

    expect(h.c.phaseName).toBe('error');
    expect(h.box.dataset.signPhase).toBe('error');
    expect(h.placeholder.hidden).toBe(false);
    expect(h.title.textContent).toBe('手语参考读不出');
    expect(h.status.textContent).toContain('H.264');
    expect(h.retry.hidden).toBe(false);
    expect(h.sign.hidden).toBe(true);
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError.mock.calls[0][0]).toContain('手语参考片读不出');

    // 重复 error 事件不重复 toast
    h.sign.emit('error');
    expect(h.onError).toHaveBeenCalledTimes(1);
  });

  it('解码错误码给出对应原因；点重试会重新载入并在就绪后恢复', () => {
    const h = makeHarness({ mainTime: 1, mainPaused: true });
    h.c.load('bad.mp4');
    h.sign.error = { code: 3 }; // DECODE
    h.sign.emit('error');
    expect(h.status.textContent).toContain('解码失败');

    // 模拟用户点占位里的「重新载入」：浏览器重新发起加载，error 清空
    h.sign.error = null;
    h.sign.readyState = 0;
    h.retry.dispatchEvent(new Event('click'));
    expect(h.c.phaseName).toBe('loading');
    expect(h.sign.src).toBe('bad.mp4');

    signReady(h, 1);
    expect(h.c.phaseName).toBe('ready');
    expect(h.placeholder.hidden).toBe(true);
  });

  it('clear() 移除源并回到位置占位，之后 tick 不再操作参考片', () => {
    const h = makeHarness({ mainTime: 3 });
    h.c.load('ref.mp4');
    signReady(h, 3);
    h.c.clear();

    expect(h.c.phaseName).toBe('idle');
    expect(h.sign.removedAttributes).toContain('src');
    expect(h.sign.loadCalls).toBeGreaterThanOrEqual(2); // load() 与 clear() 各一次
    expect(h.sign.hidden).toBe(true);
    expect(h.placeholder.hidden).toBe(false);
    expect(h.title.textContent).toBe('手语小窗（位置预览）');

    const logLen = h.sign.seekLog.length;
    h.c.tick(99, true);
    expect(h.sign.seekLog.length).toBe(logLen);
  });

  it('destroy() 后移除全部媒体事件与重试点击监听，不再响应事件', () => {
    const h = makeHarness();
    h.c.load('ref.mp4');
    expect(h.sign.listenerCount('loadeddata')).toBe(1);
    expect(h.sign.listenerCount('error')).toBe(1);
    h.c.destroy();
    expect(h.sign.listenerCount('loadeddata')).toBe(0);
    expect(h.sign.listenerCount('error')).toBe(0);

    // 销毁后再发事件/调用不抛错
    expect(() => {
      h.sign.emit('loadeddata');
      h.c.tick(1, true);
      h.c.seekToMain(2);
    }).not.toThrow();
  });
});
