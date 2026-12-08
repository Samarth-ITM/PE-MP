import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconPause, IconPlay, IconReplay } from './Icons.tsx';

export interface DemoScene {
  /** What the viewer should understand from this scene; shown as the caption. */
  caption: string;
  durationMs: number;
  render: () => ReactNode;
}

export interface DemoPlayerProps {
  id: string;
  title: string;
  summary: string;
  scenes: DemoScene[];
  /** Start playing when the player scrolls into view (skipped for reduced motion). */
  autoPlay?: boolean;
}

const TICK_MS = 100;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

function formatSeconds(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * A lightweight "video": animated scenes with captions, a progress bar and play controls.
 * Built from HTML/SVG rather than video files, so it is crisp at any size, works offline,
 * and every caption is real text that screen readers and search can use.
 */
export function DemoPlayer({ id, title, summary, scenes, autoPlay = false }: DemoPlayerProps) {
  const total = scenes.reduce((sum, s) => sum + s.durationMs, 0);
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const autoStarted = useRef(false);

  let sceneIndex = 0;
  let sceneStart = 0;
  for (let i = 0; i < scenes.length; i++) {
    if (elapsed < sceneStart + scenes[i].durationMs || i === scenes.length - 1) {
      sceneIndex = i;
      break;
    }
    sceneStart += scenes[i].durationMs;
  }
  const scene = scenes[sceneIndex];

  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setInterval(() => {
      setElapsed((prev) => {
        const next = prev + TICK_MS;
        if (next >= total) {
          setPlaying(false);
          setEnded(true);
          return total;
        }
        return next;
      });
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing, total]);

  // Play when scrolled into view; pause when scrolled away.
  useEffect(() => {
    const el = rootRef.current;
    if (!autoPlay || !el || typeof IntersectionObserver === 'undefined' || prefersReducedMotion()) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !autoStarted.current) {
          autoStarted.current = true;
          setPlaying(true);
        } else if (!entry.isIntersecting) {
          setPlaying(false);
        }
      },
      { threshold: 0.6 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoPlay]);

  const toggle = useCallback(() => {
    if (ended) {
      setElapsed(0);
      setEnded(false);
      setPlaying(true);
      return;
    }
    setPlaying((p) => !p);
  }, [ended]);

  const jumpTo = (index: number) => {
    const start = scenes.slice(0, index).reduce((sum, s) => sum + s.durationMs, 0);
    setElapsed(start);
    setEnded(false);
  };

  const percent = total > 0 ? Math.min(100, (elapsed / total) * 100) : 0;
  const titleId = `${id}-title`;

  return (
    // Before the first play the opening scene animates in as a poster; after that, pausing freezes it.
    <figure
      className={`demo ${playing ? 'is-playing' : elapsed > 0 && !ended ? 'is-paused' : 'is-poster'}`}
      ref={rootRef}
      aria-labelledby={titleId}
    >
      <div className="demo-stage" onClick={toggle} role="presentation">
        {/* Re-keyed per scene so CSS animations restart from the beginning. */}
        <div className="demo-scene" key={`${sceneIndex}`} data-scene={sceneIndex}>
          {scene.render()}
        </div>
        {!playing ? (
          <span className="demo-overlay" aria-hidden="true">
            <span className="demo-big-play">{ended ? <IconReplay size={30} /> : <IconPlay size={30} />}</span>
          </span>
        ) : null}
      </div>
      <p className="demo-caption" aria-live={playing ? 'polite' : 'off'}>
        <span className="demo-step">
          {sceneIndex + 1}/{scenes.length}
        </span>{' '}
        {scene.caption}
      </p>
      <div className="demo-controls">
        <button
          type="button"
          className="demo-btn"
          onClick={toggle}
          aria-label={ended ? `Replay: ${title}` : playing ? `Pause: ${title}` : `Play: ${title}`}
        >
          {ended ? <IconReplay /> : playing ? <IconPause /> : <IconPlay />}
        </button>
        <div
          className="demo-progress"
          role="progressbar"
          aria-label={`${title} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
        >
          {scenes.map((s, i) => {
            const start = scenes.slice(0, i).reduce((sum, x) => sum + x.durationMs, 0);
            const fill = Math.max(0, Math.min(1, (elapsed - start) / s.durationMs));
            return (
              <button
                key={i}
                type="button"
                className="demo-seg"
                style={{ flexGrow: s.durationMs }}
                onClick={() => jumpTo(i)}
                aria-label={`Scene ${i + 1}: ${s.caption}`}
                title={s.caption}
              >
                <span className="demo-seg-fill" style={{ transform: `scaleX(${fill})` }} />
              </button>
            );
          })}
        </div>
        <span className="demo-time">
          {formatSeconds(elapsed)} / {formatSeconds(total)}
        </span>
      </div>
      <figcaption>
        <strong id={titleId}>{title}</strong>
        <span>{summary}</span>
      </figcaption>
    </figure>
  );
}
