import Lenis from 'lenis';
import { useEffect, useRef, type RefObject } from 'react';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Smooth, momentum-style page scrolling (Lenis). Off for reduced-motion users and in tests. */
export function useSmoothScroll(): RefObject<Lenis | null> {
  const ref = useRef<Lenis | null>(null);
  useEffect(() => {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') return undefined;
    const lenis = new Lenis({ autoRaf: true, lerp: 0.12, smoothWheel: true });
    ref.current = lenis;
    return () => {
      lenis.destroy();
      ref.current = null;
    };
  }, []);
  return ref;
}

/** Fades `.reveal` children in as they scroll into view. Everything shows at once without support. */
export function useReveal(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    const items = Array.from(el.querySelectorAll<HTMLElement>('.reveal'));
    if (typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) {
      items.forEach((i) => i.classList.add('is-in'));
      return undefined;
    }
    // Anything already on screen shows at once, so the first view never waits on the observer.
    const vh = window.innerHeight || 0;
    items.forEach((i) => {
      const top = i.getBoundingClientRect().top;
      if (vh > 0 && top < vh) i.classList.add('is-in');
    });
    // Safety net: if the observer never reports (background tab, odd embed), show everything.
    let reported = false;
    const fallback = window.setTimeout(() => {
      if (!reported) items.forEach((i) => i.classList.add('is-in'));
    }, 1500);
    const io = new IntersectionObserver(
      (entries) => {
        reported = true;
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('is-in');
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
    );
    items.filter((i) => !i.classList.contains('is-in')).forEach((i) => io.observe(i));
    return () => {
      window.clearTimeout(fallback);
      io.disconnect();
    };
  }, [root]);
}
