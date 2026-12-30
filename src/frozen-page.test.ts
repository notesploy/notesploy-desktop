import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASK_AGAIN_MS,
  QUIET_MS,
  watchForFrozenPage,
  type FrozenPageBox,
} from './frozen-page';

const [WAIT, RELOAD] = [0, 1];

class FakeWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    forcefullyCrashRenderer: vi.fn(),
  });
  visible = true;
  minimized = false;
  isDestroyed = () => false;
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
}

function setup() {
  const window = new FakeWindow();
  const boxes: FrozenPageBox[] = [];
  let choose = (_choice: number) => {};
  const ask = vi.fn((box: FrozenPageBox) => {
    boxes.push(box);
    return new Promise<number>((resolve) => {
      choose = resolve;
      // As Electron does: like a click on the button for "cancel".
      box.signal.addEventListener('abort', () => resolve(box.cancelId));
    });
  });
  const page = watchForFrozenPage({
    window,
    ask,
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  });
  const contents = window.webContents;
  return {
    window,
    contents,
    boxes,
    ask,
    page,
    hang: () => contents.emit('unresponsive'),
    async choose(choice: number) {
      choose(choice);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('watchForFrozenPage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps quiet about a page that recovers soon', async () => {
    const { contents, hang, ask } = setup();
    hang();
    await pass(QUIET_MS - 1);
    contents.emit('responsive');
    await pass(QUIET_MS);
    expect(ask).not.toHaveBeenCalled();
  });

  it('offers to wait or to reload, and says what that costs', async () => {
    const { contents, hang, boxes, choose } = setup();
    hang();
    await pass(QUIET_MS);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({
      message: 'This page is not responding',
      buttons: ['Wait', 'Reload'],
      defaultId: WAIT,
      cancelId: WAIT,
    });
    expect(boxes[0].detail).toContain('may not be saved');
    await choose(RELOAD);
    // The renderer is gone, which load-recovery.ts answers with a new page.
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
  });

  it('asks again after a while when the user chose to wait', async () => {
    const { contents, hang, boxes, choose } = setup();
    hang();
    await pass(QUIET_MS);
    await choose(WAIT);
    await pass(ASK_AGAIN_MS - 1);
    expect(boxes).toHaveLength(1);
    await pass(1);
    expect(boxes).toHaveLength(2);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('takes the question back when the page answers again', async () => {
    const { contents, hang, boxes } = setup();
    hang();
    await pass(QUIET_MS);
    contents.emit('responsive');
    expect(boxes[0].signal.aborted).toBe(true);
    await pass(10 * ASK_AGAIN_MS);
    expect(boxes).toHaveLength(1);
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled();
  });

  it('asks at once when a window in the tray is opened again', async () => {
    const { window, hang, boxes } = setup();
    hang();
    window.visible = false;
    await pass(QUIET_MS);
    expect(boxes).toHaveLength(0);
    window.visible = true;
    window.emit('show');
    expect(boxes).toHaveLength(1);
    // One question at a time.
    window.emit('restore');
    expect(boxes).toHaveLength(1);
  });

  it('asks at once when the user calls for the window', () => {
    const { page, hang, boxes } = setup();
    page.windowOpened();
    expect(boxes).toHaveLength(0);
    hang();
    page.windowOpened();
    expect(boxes).toHaveLength(1);
  });

  it('starts over with a page that hangs once more', async () => {
    const { contents, hang, boxes } = setup();
    hang();
    await pass(QUIET_MS);
    contents.emit('responsive');
    hang();
    await pass(QUIET_MS);
    expect(boxes).toHaveLength(2);
    contents.emit('render-process-gone');
    await pass(10 * ASK_AGAIN_MS);
    expect(boxes).toHaveLength(2);
  });
});
