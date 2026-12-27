import "../chunk-VHAA22YE.js";
import { use, useEffect, useRef } from "react";
import { registerEntryStateCollector } from "../entryState.js";
import { nextRestoreAction, RESTORE_DEADLINE_MS } from "../scrollRestore.js";
import { TinkerableContext } from "../TinkerableContext.js";
import { useEntryState, useNavigationDirection } from "../useEntryState.js";
const SCROLL_KEY = "ir.scroll";
const documentScroller = () => {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const el = () => document.scrollingElement ?? document.documentElement;
  return {
    offset: () => window.scrollY,
    scrollTo: (top) => window.scrollTo(0, top),
    scrollHeight: () => el().scrollHeight,
    clientHeight: () => window.innerHeight,
    listen: (onScroll) => {
      window.addEventListener("scroll", onScroll, { passive: true });
      return () => window.removeEventListener("scroll", onScroll);
    }
  };
};
const elementScroller = (el) => ({
  offset: () => el.scrollTop,
  scrollTo: (top) => {
    el.scrollTop = top;
  },
  scrollHeight: () => el.scrollHeight,
  clientHeight: () => el.clientHeight,
  listen: (onScroll) => {
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }
});
const LATE_CHECK_FRAMES = 6;
const afterFrames = (count, then) => {
  requestAnimationFrame(() => count > 1 ? afterFrames(count - 1, then) : then());
};
const ScrollRestoration = ({ scroller } = {}) => {
  const { value: rememberedOffset } = useEntryState(SCROLL_KEY);
  const direction = useNavigationDirection();
  const { navigationState } = use(TinkerableContext);
  const hasFragment = Boolean(navigationState.hash);
  const scrollerRef = useRef(scroller);
  scrollerRef.current = scroller;
  const resolve = () => {
    const el = scrollerRef.current?.current;
    return el ? elementScroller(el) : documentScroller();
  };
  useEffect(() => {
    return registerEntryStateCollector(SCROLL_KEY, () => {
      const s = resolve();
      const offset = s?.offset() ?? 0;
      return offset > 0 ? Math.round(offset) : void 0;
    });
  }, []);
  useEffect(() => {
    if (direction === "push") return;
    if (hasFragment) return;
    if (typeof rememberedOffset !== "number") return;
    const initial = resolve();
    if (!initial) return;
    let s = initial;
    const startedAt = Date.now();
    let userScrolled = false;
    let done = false;
    let lateCheckPending = false;
    const finish = () => {
      done = true;
      stopListening();
      observer?.disconnect();
      timers.forEach(clearTimeout);
    };
    const onScroll = () => {
      if (!done) userScrolled = true;
    };
    let watched = scrollerRef.current?.current;
    const followScroller = () => {
      const el = scrollerRef.current?.current;
      if (!el || el === watched) return;
      watched = el;
      stopListening();
      s = elementScroller(el);
      stopListening = s.listen(onScroll);
    };
    const attempt = (lateCheck = false) => {
      if (done) return;
      followScroller();
      if (lateCheckPending && !lateCheck) return;
      const elapsedMs = Date.now() - startedAt;
      const action = nextRestoreAction({
        target: rememberedOffset,
        scrollHeight: s.scrollHeight(),
        clientHeight: s.clientHeight(),
        current: s.offset(),
        elapsedMs,
        userScrolled
      });
      if (action === "wait") return;
      if (action === "apply" && elapsedMs >= RESTORE_DEADLINE_MS && !lateCheck) {
        lateCheckPending = true;
        afterFrames(LATE_CHECK_FRAMES, () => attempt(true));
        return;
      }
      if (action === "apply") s.scrollTo(rememberedOffset);
      finish();
    };
    let stopListening = s.listen(onScroll);
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => attempt());
    observer?.observe(document.body, { childList: true, subtree: true });
    const timers = [0, 120, 300, 600, RESTORE_DEADLINE_MS].map((ms) => setTimeout(() => attempt(), ms));
    return finish;
  }, [rememberedOffset, direction, hasFragment]);
  return null;
};
export {
  ScrollRestoration
};
//# sourceMappingURL=ScrollRestoration.js.map