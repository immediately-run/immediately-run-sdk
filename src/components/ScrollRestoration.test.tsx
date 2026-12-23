/**
 * @jest-environment jsdom
 */
import { act, createRef } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { receiveNavigation, resetEntryState, takeQueuedEntryState } from '../entryState';
import { RESTORE_DEADLINE_MS } from '../scrollRestore';
import { TinkerableContext, type TinkerableState } from '../TinkerableContext';
import { ScrollRestoration } from './ScrollRestoration';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseCtx = (hash = ''): TinkerableState => ({
  outerHref: 'https://localhost/present/github/acme/blog/main/spec',
  navigationState: {
    mode: 'present',
    provider: 'github',
    namespace: 'acme',
    repository: 'blog',
    ref: 'main',
    sandboxPath: '/spec',
    hash,
    search: '',
  },
  routingSpec: { routes: [] },
  filesMetadata: {},
});

const mount = (ui: ReactNode, ctx: TinkerableState = baseCtx()) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<TinkerableContext value={ctx}>{ui}</TinkerableContext>));
  return { unmount: () => act(() => root.unmount()) };
};

/** A scroller with settable geometry — jsdom has no layout, so the heights that
 *  drive the convergence loop are defined here explicitly. */
const makeScroller = (scrollHeight: number, clientHeight = 700) => {
  const el = document.createElement('div');
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  let height = scrollHeight;
  Object.defineProperty(el, 'scrollHeight', { get: () => height, configurable: true });
  el.scrollTop = 0;
  document.body.appendChild(el);
  return { el, grow: (to: number) => (height = to) };
};

/** Hold the main thread past the deadline: the clock moves on and no timer runs, so
 *  the restore's first sample is a late one. */
const blockPastDeadline = () => jest.setSystemTime(Date.now() + RESTORE_DEADLINE_MS * 2);

beforeEach(() => {
  jest.useFakeTimers();
  resetEntryState();
});
afterEach(() => {
  jest.useRealTimers();
  Reflect.deleteProperty(document.documentElement, 'scrollHeight'); // back to jsdom's own
  resetEntryState();
  document.body.innerHTML = '';
});

describe('ScrollRestoration (R3-627)', () => {
  it('remembers the container offset for the entry being left', () => {
    const { el } = makeScroller(2400);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    el.scrollTop = 640;
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);
    expect(takeQueuedEntryState()).toEqual({ 'ir.scroll': 640 });
    unmount();
  });

  it('remembers nothing at the top of a page, so most entries carry no scratch', () => {
    const { el } = makeScroller(2400);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    el.scrollTop = 0;
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);
    expect(takeQueuedEntryState()).toBeUndefined();
    unmount();
  });

  it('stops being asked once unmounted', () => {
    const { el } = makeScroller(2400);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    el.scrollTop = 100;
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);
    unmount();
    expect(takeQueuedEntryState()).toBeUndefined();
  });

  it('restores the offset on a back traversal once the content is tall enough', () => {
    const { el, grow } = makeScroller(700); // too short at first: 0px reachable
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);

    act(() => void jest.advanceTimersByTime(120));
    expect(el.scrollTop).toBe(0); // still too short — must NOT clamp to the top

    grow(2400);
    act(() => void jest.advanceTimersByTime(200));
    expect(el.scrollTop).toBe(640);
    unmount();
  });

  it('does not restore on an ordinary forward navigation', () => {
    const { el } = makeScroller(2400);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'push' }));
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);
    act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS + 50));
    expect(el.scrollTop).toBe(0);
    unmount();
  });

  it('stands down when the arrival URL carries a fragment', () => {
    const { el } = makeScroller(2400);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
    const { unmount } = mount(<ScrollRestoration scroller={ref} />, baseCtx('section-3'));
    act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS + 50));
    expect(el.scrollTop).toBe(0); // the deep link wins
    unmount();
  });

  it('gives up rather than scrolling a page whose content never grew', () => {
    const { el } = makeScroller(700);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);
    act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS + 50));
    expect(el.scrollTop).toBe(0);
    unmount();
  });

  it('abandons the moment the reader scrolls, and leaves them where they are', () => {
    const { el, grow } = makeScroller(700);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = el;
    act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
    const { unmount } = mount(<ScrollRestoration scroller={ref} />);

    // The reader starts reading while the content is still filling in.
    el.scrollTop = 120;
    act(() => el.dispatchEvent(new Event('scroll')));
    grow(2400);
    act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS + 50));

    expect(el.scrollTop).toBe(120);
    unmount();
  });

  describe('when the first sample runs after the deadline (IR-165)', () => {
    const mountLate = (scrollHeight: number) => {
      const { el } = makeScroller(scrollHeight);
      act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
      const { unmount } = mount(<ScrollRestoration scroller={{ current: el }} />);
      blockPastDeadline();
      return { el, unmount };
    };

    it('restores the offset when the page can hold it', () => {
      const { el, unmount } = mountLate(2400);
      act(() => void jest.advanceTimersByTime(200));
      expect(el.scrollTop).toBe(640);
      unmount();
    });

    it.each([
      ['just after that sample', 0],
      ['four frames after it, as measured on a slow CPU', 4 * 16],
    ])('leaves the reader alone when their scroll event lands %s', (_when, delayMs) => {
      const { el, unmount } = mountLate(2400);
      act(() => void jest.advanceTimersByTime(0)); // the late sample
      act(() => void jest.advanceTimersByTime(delayMs));
      expect(el.scrollTop).toBe(0); // it must wait, not apply
      el.scrollTop = 240;
      act(() => void el.dispatchEvent(new Event('scroll')));
      act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS * 2));
      expect(el.scrollTop).toBe(240);
      unmount();
    });

    it('still waits for that scroll event when the page changes meanwhile', async () => {
      const { el, unmount } = mountLate(2400);
      act(() => void jest.advanceTimersByTime(0)); // the late sample
      await act(async () => void document.body.appendChild(document.createElement('p')));
      expect(el.scrollTop).toBe(0); // the DOM change's sample must not scroll
      act(() => void jest.advanceTimersByTime(200));
      expect(el.scrollTop).toBe(640);
      unmount();
    });

    it.each([
      ['appears', null],
      ['is replaced', 2400],
    ])('leaves the reader alone when they scroll a scroller that %s during the wait', async (_how, first) => {
      Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 2400 });
      const ref = { current: first === null ? null : makeScroller(first).el };
      act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
      const { unmount } = mount(<ScrollRestoration scroller={ref} />);
      blockPastDeadline();
      act(() => void jest.advanceTimersByTime(0)); // the late sample
      const { el } = makeScroller(2400);
      ref.current = el;
      await act(async () => undefined); // the DOM change is sampled
      el.scrollTop = 240;
      act(() => void el.dispatchEvent(new Event('scroll')));
      act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS));
      expect(el.scrollTop).toBe(240);
      unmount();
    });

    it('gives up when the page is too short', () => {
      const { el, unmount } = mountLate(700);
      act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS * 2));
      expect(el.scrollTop).toBe(0);
      unmount();
    });

    it('does not scroll after an unmount during the wait', () => {
      const { el, unmount } = mountLate(2400);
      act(() => void jest.advanceTimersByTime(0)); // the late sample
      unmount();
      act(() => void jest.advanceTimersByTime(200));
      expect(el.scrollTop).toBe(0);
    });
  });

  describe('when the scroller is not in the page yet (IR-165)', () => {
    const mountWithoutScroller = () => {
      const ref: { current: HTMLElement | null } = { current: null };
      act(() => receiveNavigation({ state: { 'ir.scroll': 640 }, direction: 'back' }));
      return { ref, ...mount(<ScrollRestoration scroller={ref} />) };
    };

    it('restores it once it appears', () => {
      const { ref, unmount } = mountWithoutScroller();
      act(() => void jest.advanceTimersByTime(120));
      ref.current = makeScroller(2400).el;
      act(() => void jest.advanceTimersByTime(200));
      expect(ref.current.scrollTop).toBe(640);
      unmount();
    });

    it('stops listening to the document once it has moved over', () => {
      const listening = new Set<unknown>();
      const add = jest.spyOn(window, 'addEventListener').mockImplementation((type, fn) => {
        if (type === 'scroll') listening.add(fn);
      });
      const remove = jest.spyOn(window, 'removeEventListener').mockImplementation((type, fn) => {
        if (type === 'scroll') listening.delete(fn);
      });
      const { ref, unmount } = mountWithoutScroller();
      expect(listening.size).toBeGreaterThan(0);
      ref.current = makeScroller(2400).el;
      act(() => void jest.advanceTimersByTime(200));
      unmount();
      expect(listening.size).toBe(0);
      add.mockRestore();
      remove.mockRestore();
    });

    it('leaves the reader alone when they scroll it first', async () => {
      const { ref, unmount } = mountWithoutScroller();
      act(() => void jest.advanceTimersByTime(120));
      const { el, grow } = makeScroller(700);
      ref.current = el;
      await act(async () => undefined); // the DOM change is sampled
      el.scrollTop = 120;
      act(() => void el.dispatchEvent(new Event('scroll')));
      grow(2400);
      act(() => void jest.advanceTimersByTime(RESTORE_DEADLINE_MS));
      expect(el.scrollTop).toBe(120);
      unmount();
    });
  });
});
