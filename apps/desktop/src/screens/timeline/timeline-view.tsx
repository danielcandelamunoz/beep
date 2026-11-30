// Vertical Session & Prompt Timeline (#781): 360px card beside the live session pane.
// Virtualized around the scroll viewport so 2,000+ turns stay smooth.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import {
  deriveTimelineLayout,
  loadOlderTimeline,
  openTimelineTurn,
  timelineStore,
} from "../../parts/timeline/timeline-controller.ts";
import {
  visibleTimelineSlice,
  type TimelinePoint,
  type TimelineTurn,
} from "../../stores/timeline/timeline-state.ts";
import { base } from "../../ui/format.ts";
import { EmptyPanel, SkeletonRows, Spinner } from "../../ui/kit.tsx";

const LOAD_MORE_MARGIN = 360;

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function pointTitle(point: TimelinePoint): string {
  const { turn } = point;
  const name = turn.title?.trim() || base(turn.cwd) || turn.session;
  return `${turn.machine_name}: ${name} (${turn.agent}), ${new Date(point.atMs).toLocaleString()}`;
}

export function TimelineColumn() {
  const store = useStore(timelineStore);
  const { turns, loading, loadingOlder, error, needsUpdate, selectedTurnKey } = store;

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(800);
  const [focusedTurnKey, setFocusedTurnKey] = useState<string | null>(null);

  const layout = useMemo(
    () => deriveTimelineLayout(store),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turns, selectedTurnKey, store.openSessionId, store.version],
  );

  const slice = useMemo(
    () => visibleTimelineSlice(layout, scrollTop, viewportH),
    [layout, scrollTop, viewportH],
  );

  // Measure viewport height so virtualization stays accurate on window resize.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setViewportH(el.clientHeight || 800);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 800));
    ro.observe(el);
    return () => ro.disconnect();
  }, [turns.length > 0]);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    if (el.scrollHeight - el.scrollTop - el.clientHeight < LOAD_MORE_MARGIN) {
      void loadOlderTimeline();
    }
  }, []);

  const scrollPointIntoView = useCallback((y: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const bottom = top + el.clientHeight;
    if (y - 48 < top) {
      el.scrollTop = Math.max(0, y - 64);
    } else if (y + 56 > bottom) {
      el.scrollTop = Math.max(0, y - el.clientHeight + 80);
    }
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const keys = layout.promptKeys;
      if (!keys.length) return;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const currentKey = focusedTurnKey ?? selectedTurnKey;
        const idx = currentKey ? keys.indexOf(currentKey) : -1;
        const nextIdx =
          e.key === "ArrowDown"
            ? idx < 0
              ? 0
              : Math.min(keys.length - 1, idx + 1)
            : idx < 0
              ? 0
              : Math.max(0, idx - 1);
        const nextKey = keys[nextIdx];
        setFocusedTurnKey(nextKey);
        const point = layout.points.find(p => p.kind === "prompt" && p.turnKey === nextKey);
        if (point) scrollPointIntoView(point.y);
        return;
      }

      if (e.key === "Enter") {
        const activeKey = focusedTurnKey ?? selectedTurnKey ?? keys[0];
        const point = layout.points.find(p => p.kind === "prompt" && p.turnKey === activeKey);
        if (point) {
          e.preventDefault();
          openTimelineTurn(point.turn);
        }
      }
    },
    [focusedTurnKey, selectedTurnKey, layout.promptKeys, layout.points, scrollPointIntoView],
  );

  const handleOpen = useCallback((turn: TimelineTurn) => {
    setFocusedTurnKey(null);
    openTimelineTurn(turn);
  }, []);

  if (error && !turns.length) {
    return (
      <div className="tline-scroll">
        <EmptyPanel title="Timeline not read" text={error} error />
      </div>
    );
  }

  if (loading && !turns.length) {
    return (
      <div className="tline-scroll">
        <SkeletonRows widths={[80, 62, 71, 55, 76, 66]} />
      </div>
    );
  }

  if (!turns.length) {
    return (
      <div className="tline-scroll">
        {needsUpdate.length > 0 && <OutdatedNotice machines={needsUpdate} />}
        <EmptyPanel title="Nothing yet" text="Prompts you send to your agents show here." />
      </div>
    );
  }

  return (
    <div
      className="tline-scroll"
      ref={scrollerRef}
      tabIndex={0}
      aria-label="Session timeline"
      onScroll={onScroll}
      onKeyDown={onKeyDown}
    >
      {needsUpdate.length > 0 && <OutdatedNotice machines={needsUpdate} />}
      <div className="tline-track" style={{ height: layout.height }}>
        <svg className="tline-lines" width="100%" height={layout.height} aria-hidden="true">
          {slice.lines.map(line => (
            <line
              key={line.key}
              x1={line.x}
              x2={line.x}
              y1={line.top}
              y2={line.bottom}
              stroke={line.color}
              strokeWidth={line.working ? 3 : 1}
              strokeOpacity={line.working ? (line.faint ? 0.38 : 0.92) : line.faint ? 0.16 : 0.36}
              strokeLinecap="round"
            />
          ))}
          {slice.waits.map(wait => (
            <g key={wait.key}>
              <line
                x1={wait.x}
                x2={wait.x}
                y1={wait.top}
                y2={wait.bottom}
                stroke="var(--ink)"
                strokeWidth={4}
              />
              <line
                x1={wait.x}
                x2={wait.x}
                y1={wait.top}
                y2={wait.bottom}
                stroke="var(--accent)"
                strokeWidth={1.5}
                strokeOpacity={wait.faint ? 0.45 : 0.95}
                strokeLinecap="round"
              />
            </g>
          ))}
          {slice.ticks.map(tick => (
            <line
              key={tick.key}
              x1={tick.x + 3}
              x2={tick.x + 7}
              y1={tick.y}
              y2={tick.y}
              stroke={tick.color}
              strokeOpacity={tick.faint ? 0.28 : 0.72}
            />
          ))}
          {slice.points.map(point => (
            <g key={point.key} opacity={point.faint ? 0.44 : 1}>
              {(point.label || point.kind === "prompt") && (
                <line
                  x1={point.x}
                  x2={layout.textX - 4}
                  y1={point.y}
                  y2={point.y}
                  stroke={point.color}
                  strokeOpacity={0.24}
                  strokeDasharray="1 3"
                />
              )}
              {point.radius > 0 && (
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={point.radius}
                  fill={point.filled ? point.color : "var(--ink)"}
                  stroke={point.filled ? "none" : point.tone === "err" ? "var(--err)" : point.color}
                  strokeWidth={point.filled ? 0 : 1.5}
                />
              )}
            </g>
          ))}
        </svg>

        {slice.notes.map(note =>
          note.day ? (
            <h4 key={note.key} className="tline-day" style={{ top: note.y }}>
              {note.day}
            </h4>
          ) : (
            <span key={note.key} className="tline-quiet" style={{ top: note.y }}>
              {note.quiet} quiet
            </span>
          ),
        )}

        {slice.points.map(point => (
          <TimelinePointRow
            key={point.key}
            point={point}
            textX={layout.textX}
            selected={point.turnKey === selectedTurnKey && point.kind === "prompt"}
            focused={point.turnKey === focusedTurnKey && point.kind === "prompt"}
            onOpen={handleOpen}
          />
        ))}
      </div>

      {loadingOlder && (
        <div className="tline-more">
          <Spinner dot />
          <span>Loading older turns…</span>
        </div>
      )}
    </div>
  );
}

function OutdatedNotice({ machines }: { machines: readonly { machine_id: string; machine_name: string }[] }) {
  return (
    <div className="tline-outdated" role="status">
      {machines.map(m => (
        <div key={m.machine_id}>{m.machine_name} needs an update to show here</div>
      ))}
    </div>
  );
}

function TimelinePointRow({
  point,
  textX,
  selected,
  focused,
  onOpen,
}: {
  point: TimelinePoint;
  textX: number;
  selected: boolean;
  focused: boolean;
  onOpen: (turn: TimelineTurn) => void;
}) {
  const showTime = point.kind === "prompt" || (point.kind === "end" && Boolean(point.label));
  const hasButton = point.kind === "prompt" || point.kind === "steer" || point.kind === "now" || Boolean(point.label);
  const nonUser = point.kind === "prompt" && !point.filled;

  return (
    <>
      {point.header && (
        <span
          className={`tline-sess${point.faint ? " faint" : ""}`}
          style={{ top: point.y - 23, left: textX }}
          title={point.header}
        >
          {point.header}
        </span>
      )}
      {showTime && (
        <time
          className="tline-time"
          style={{ top: point.y }}
          dateTime={new Date(point.atMs).toISOString()}
        >
          {formatClock(point.atMs)}
        </time>
      )}
      {point.kind === "now" && (
        <span className="tline-now" style={{ top: point.y, left: point.x }}>
          <Spinner dot />
        </span>
      )}
      {hasButton ? (
        <button
          type="button"
          className={`tline-mark ${point.kind}${nonUser ? " auto" : ""}${point.tone !== "default" ? ` tone-${point.tone}` : ""}${focused ? " focused" : ""}${point.faint ? " faint" : ""}`}
          aria-current={selected ? "true" : undefined}
          style={{ top: point.y - 11, left: textX }}
          title={pointTitle(point)}
          onClick={() => onOpen(point.turn)}
        >
          {point.kind === "prompt" && !nonUser ? (
            <>
              <b>{point.label}</b>
              {point.detail && <span>{point.detail}</span>}
            </>
          ) : (
            <>
              <span className="tline-lbl">{point.label}</span>
              {point.detail && <span className="tline-sub">{point.detail}</span>}
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          className="tline-dot-hit"
          aria-label={pointTitle(point)}
          title={pointTitle(point)}
          style={{ top: point.y - 8, left: point.x - 8 }}
          onClick={() => onOpen(point.turn)}
        />
      )}
    </>
  );
}

/// Shown in `.cc-main` only before a turn is opened (loading or empty Timeline).
export function TimelinePlaceholder() {
  const { loading, turns, error } = useStore(timelineStore);
  if (error && !turns.length) {
    return <EmptyPanel title="Timeline not read" text={error} error />;
  }
  if (loading && !turns.length) {
    return <EmptyPanel spin text="Reading session timeline…" />;
  }
  return (
    <EmptyPanel
      title="Session timeline"
      text="Select a prompt on the left to open its conversation at that turn."
    />
  );
}
