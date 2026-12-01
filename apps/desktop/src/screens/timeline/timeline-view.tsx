// Horizontal Session & Prompt Timeline (#781): fixed non-scrolling left session column
// paired with a horizontal time canvas (collapsed quiet stretches, tool ticks, permission
// wait bars, steer dots) split above or beside the live session conversation pane.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useStore } from "zustand";
import {
  deriveTimelineLayout,
  loadOlderTimeline,
  openTimelineTurn,
  setTimelineFilter,
  setTimelineSplit,
  setTimelineZoom,
  timelineStore,
} from "../../parts/timeline/timeline-controller.ts";
import {
  visibleSessionRows,
  type TimelineBar,
  type TimelineSessionRow,
  type TimelineZoom,
} from "../../stores/timeline/timeline-state.ts";
import { EmptyPanel, SkeletonRows, Spinner } from "../../ui/kit.tsx";

const LOAD_OLDER_MARGIN = 120;

interface HoverTip {
  bar: TimelineBar;
  row: TimelineSessionRow;
  x: number;
  y: number;
}

function formatClock(sec: number): string {
  return new Date(sec * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function HorizontalTimeline() {
  const store = useStore(timelineStore);
  const { turns, loading, loadingOlder, error, needsUpdate, filter, pxPerMin, split, selectedTurnKey } = store;

  const leftRowsRef = useRef<HTMLDivElement | null>(null);
  const rulerWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(320);
  const [hover, setHover] = useState<HoverTip | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const scrolledInitially = useRef(false);

  const layout = useMemo(
    () => deriveTimelineLayout(store),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turns, selectedTurnKey, store.openSessionId, filter, pxPerMin, store.version],
  );

  const slice = useMemo(
    () => visibleSessionRows(layout, scrollTop, viewportH),
    [layout, scrollTop, viewportH],
  );

  const scrollToNow = useCallback(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const target = Math.max(0, layout.totalWidth - wrap.clientWidth);
    wrap.scrollLeft = target;
    if (rulerWrapRef.current) rulerWrapRef.current.scrollLeft = target;
  }, [layout.totalWidth]);

  useLayoutEffect(() => {
    if (!turns.length || scrolledInitially.current) return;
    scrolledInitially.current = true;
    scrollToNow();
  }, [turns.length, scrollToNow]);

  useEffect(() => {
    const el = canvasWrapRef.current;
    if (!el) return;
    setViewportH(el.clientHeight || 320);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 320));
    ro.observe(el);
    return () => ro.disconnect();
  }, [turns.length > 0]);

  const onCanvasScroll = useCallback(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    if (leftRowsRef.current) leftRowsRef.current.scrollTop = wrap.scrollTop;
    if (rulerWrapRef.current) rulerWrapRef.current.scrollLeft = wrap.scrollLeft;
    setScrollTop(wrap.scrollTop);
    setHover(null);
    if (wrap.scrollLeft < LOAD_OLDER_MARGIN) {
      void loadOlderTimeline();
    }
  }, []);

  const onLeftWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    if (e.deltaY !== 0) {
      wrap.scrollTop += e.deltaY;
    }
  }, []);

  const onZoom = useCallback(
    (z: TimelineZoom) => {
      setTimelineZoom(z);
      requestAnimationFrame(scrollToNow);
    },
    [scrollToNow],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!layout.rows.length) return;
      const activeKey = focusedKey ?? selectedTurnKey;

      let rowIdx = layout.rows.findIndex(r => r.bars.some(b => b.key === activeKey));
      if (rowIdx < 0) rowIdx = 0;
      const curRow = layout.rows[rowIdx];
      let barIdx = curRow.bars.findIndex(b => b.key === activeKey);
      if (barIdx < 0) barIdx = curRow.bars.length - 1;

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const nextRowIdx = e.key === "ArrowDown"
          ? Math.min(layout.rows.length - 1, rowIdx + 1)
          : Math.max(0, rowIdx - 1);
        const nextRow = layout.rows[nextRowIdx];
        const nextBar = nextRow.bars[nextRow.bars.length - 1];
        if (nextBar) {
          setFocusedKey(nextBar.key);
          const wrap = canvasWrapRef.current;
          if (wrap) {
            const top = nextRowIdx * layout.rowHeight;
            if (top < wrap.scrollTop) wrap.scrollTop = top;
            else if (top + layout.rowHeight > wrap.scrollTop + wrap.clientHeight) {
              wrap.scrollTop = top + layout.rowHeight - wrap.clientHeight;
            }
          }
        }
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const nextBarIdx = e.key === "ArrowLeft"
          ? Math.max(0, barIdx - 1)
          : Math.min(curRow.bars.length - 1, barIdx + 1);
        const nextBar = curRow.bars[nextBarIdx];
        if (nextBar) {
          setFocusedKey(nextBar.key);
          const wrap = canvasWrapRef.current;
          if (wrap) {
            if (nextBar.x < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, nextBar.x - 24);
            else if (nextBar.x + nextBar.width > wrap.scrollLeft + wrap.clientWidth) {
              wrap.scrollLeft = nextBar.x + nextBar.width - wrap.clientWidth + 24;
            }
          }
        }
        return;
      }

      if (e.key === "Enter") {
        const target = curRow.bars[barIdx];
        if (target) {
          e.preventDefault();
          setFocusedKey(null);
          openTimelineTurn(target.turn);
        }
      }
    },
    [focusedKey, selectedTurnKey, layout.rows, layout.rowHeight],
  );

  const onBarEnter = useCallback((row: TimelineSessionRow, bar: TimelineBar, e: MouseEvent<HTMLButtonElement>) => {
    const maxX = typeof window !== "undefined" ? window.innerWidth - 300 : 900;
    const maxY = typeof window !== "undefined" ? window.innerHeight - 130 : 600;
    setHover({
      row,
      bar,
      x: Math.min(maxX, e.clientX + 12),
      y: Math.min(maxY, e.clientY + 14),
    });
  }, []);

  const onBarLeave = useCallback(() => setHover(null), []);

  const onSelectBar = useCallback((bar: TimelineBar) => {
    setFocusedKey(null);
    setHover(null);
    openTimelineTurn(bar.turn);
  }, []);

  return (
    <div className="htl-card" tabIndex={0} onKeyDown={onKeyDown}>
      <div className="htl-bar">
        <div className="htl-seg" role="group" aria-label="Filter sessions">
          <button type="button" aria-pressed={filter === "all"} onClick={() => setTimelineFilter("all")}>
            All {layout.counts.all}
          </button>
          <button type="button" aria-pressed={filter === "active"} onClick={() => setTimelineFilter("active")}>
            Active {layout.counts.active}
          </button>
          <button type="button" aria-pressed={filter === "attention"} onClick={() => setTimelineFilter("attention")}>
            Attention {layout.counts.attention}
          </button>
        </div>

        <div className="htl-bar-spacer" />

        {loadingOlder && (
          <span className="htl-loading-more">
            <Spinner dot />
            <span>Loading older…</span>
          </span>
        )}

        <div className="htl-seg" role="group" aria-label="Zoom">
          <button type="button" aria-pressed={pxPerMin === 6} onClick={() => onZoom(6)}>Tight</button>
          <button type="button" aria-pressed={pxPerMin === 11} onClick={() => onZoom(11)}>Normal</button>
          <button type="button" aria-pressed={pxPerMin === 18} onClick={() => onZoom(18)}>Wide</button>
        </div>

        <div className="htl-seg" role="group" aria-label="Conversation split">
          <button type="button" aria-pressed={split === "bottom"} onClick={() => setTimelineSplit("bottom")}>
            Split bottom
          </button>
          <button type="button" aria-pressed={split === "right"} onClick={() => setTimelineSplit("right")}>
            Split right
          </button>
        </div>

        <button type="button" className="dbtn small" onClick={scrollToNow}>Now</button>
      </div>

      {needsUpdate.length > 0 && (
        <div className="htl-outdated" role="status">
          {needsUpdate.map(m => (
            <span key={m.machine_id}>{m.machine_name} needs an update to show here</span>
          ))}
        </div>
      )}

      {error && !turns.length ? (
        <div className="htl-empty">
          <EmptyPanel title="Timeline not read" text={error} error />
        </div>
      ) : loading && !turns.length ? (
        <div className="htl-empty">
          <SkeletonRows widths={[78, 64, 70, 56]} />
        </div>
      ) : !layout.rows.length ? (
        <div className="htl-empty">
          <EmptyPanel
            title={turns.length ? "No matching sessions" : "Nothing yet"}
            text={turns.length ? "Switch back to All to see every session." : "Prompts you send to your agents show here."}
          />
        </div>
      ) : (
        <div className="htl-body">
          {/* Fixed non-scrolling left session column, synced vertically with the right canvas */}
          <div className="htl-left" onWheel={onLeftWheel}>
            <div className="htl-corner">
              <span>Session</span>
              <span>State</span>
            </div>
            <div className="htl-left-rows" ref={leftRowsRef}>
              <div className="htl-left-inner" style={{ height: layout.totalHeight }}>
                <div style={{ transform: `translateY(${slice.offsetTop}px)` }}>
                  {slice.rows.map(row => (
                    <button
                      key={row.session}
                      type="button"
                      className={`htl-srow${row.open ? " open" : ""}${row.faint ? " faint" : ""}`}
                      aria-current={row.open ? "true" : undefined}
                      onClick={() => openTimelineTurn(row.newestTurn)}
                    >
                      <span className="htl-sbar" style={{ background: row.color }} />
                      <span className="htl-sinfo">
                        <span className="htl-stitle">{row.title}</span>
                        <span className="htl-smeta">
                          {[row.projectName, row.agent, row.machineName].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      {row.stateLabel && (
                        <span className={`htl-sbadge ${row.state}`}>{row.stateLabel}</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Scrollable horizontal time canvas */}
          <div className="htl-right">
            <div className="htl-ruler-wrap" ref={rulerWrapRef} aria-hidden="true">
              <div className="htl-ruler" style={{ width: layout.totalWidth }}>
                {layout.ticks.map(t => (
                  <span key={t.key} className="htl-tick" style={{ left: t.x }}>
                    {t.day ? `${t.day} ${t.label}` : t.label}
                  </span>
                ))}
                {layout.gaps.map(g => (
                  <span key={g.key} className="htl-gap-pill" style={{ left: g.x + g.width / 2 }}>
                    {g.label}
                  </span>
                ))}
                <span className="htl-now-pill" style={{ left: layout.nowX }}>
                  Now
                </span>
              </div>
            </div>

            <div className="htl-canvas-wrap" ref={canvasWrapRef} onScroll={onCanvasScroll}>
              <div className="htl-canvas" style={{ width: layout.totalWidth, height: layout.totalHeight }}>
                {layout.ticks.map(t => (
                  <div key={t.key} className="htl-gridv" style={{ left: t.x }} />
                ))}
                {layout.gaps.map(g => (
                  <div key={g.key} className="htl-gapband" style={{ left: g.x, width: g.width }} />
                ))}
                <div className="htl-nowline" style={{ left: layout.nowX }} />

                <div style={{ transform: `translateY(${slice.offsetTop}px)` }}>
                  {slice.rows.map(row => (
                    <div
                      key={row.session}
                      className={`htl-track${row.open ? " open" : ""}${row.faint ? " faint" : ""}`}
                    >
                      {row.baselineLeft !== null && (
                        <div
                          className="htl-baseline"
                          style={{
                            left: row.baselineLeft,
                            width: row.baselineWidth,
                            background: row.color,
                          }}
                        />
                      )}
                      {row.bars.map(bar => {
                        const focused = focusedKey === bar.key;
                        return (
                          <button
                            key={bar.key}
                            type="button"
                            className={`htl-turn${bar.selected ? " sel" : ""}${focused ? " focused" : ""}${bar.failed ? " failed" : ""}${bar.nonUser ? " auto" : ""}`}
                            aria-current={bar.selected ? "true" : undefined}
                            style={{
                              left: bar.x,
                              width: bar.width,
                              "--bar-c": bar.failed ? "var(--err)" : row.color,
                            } as CSSProperties}
                            onClick={() => onSelectBar(bar)}
                            onMouseEnter={e => onBarEnter(row, bar, e)}
                            onMouseLeave={onBarLeave}
                          >
                            {bar.toolPcts.map((pct, idx) => (
                              <i key={idx} className="htl-tick-mark" style={{ left: `${pct}%` }} />
                            ))}
                            {bar.waits.map((w, idx) => (
                              <i
                                key={idx}
                                className="htl-wait-bar"
                                style={{ left: `${w.leftPct}%`, width: `${w.widthPct}%` }}
                              />
                            ))}
                            {bar.steerPcts.map((pct, idx) => (
                              <i key={idx} className="htl-steer-dot" style={{ left: `${pct}%` }} />
                            ))}
                            {bar.running ? (
                              <span className="htl-spin"><Spinner dot /></span>
                            ) : (
                              <span className={`htl-dot${bar.nonUser ? " hollow" : ""}`} />
                            )}
                            <span className="htl-lbl">{bar.label}</span>
                            {bar.width >= 128 && bar.detail && (
                              <span className="htl-meta">{bar.detail}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {layout.rows.length > 0 && (
        <div className="htl-foot" aria-hidden="true">
          <span><kbd>↑↓</kbd>sessions</span>
          <span><kbd>←→</kbd>turns</span>
          <span><kbd>↵</kbd>open</span>
        </div>
      )}

      {hover && (
        <div className="htl-pop" style={{ left: hover.x, top: hover.y }} role="tooltip">
          <b>{hover.bar.label}</b>
          <div className="htl-pop-meta">
            {hover.row.title} · {hover.row.agent} @ {hover.row.machineName} · {formatClock(hover.bar.turn.at)}
            {hover.bar.detail ? ` · ${hover.bar.detail}` : ""}
          </div>
          {hover.bar.turn.steers.length > 0 && (
            <div className="htl-pop-steer">
              Steer: {hover.bar.turn.steers[hover.bar.turn.steers.length - 1].text}
            </div>
          )}
          <div className="htl-pop-reply">
            {hover.bar.turn.reply
              || (hover.bar.asking ? "Waiting for permission answer…" : hover.bar.running ? "Working…" : "Finished")}
          </div>
        </div>
      )}
    </div>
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
      text="Click any turn bar above to open its conversation at that turn."
    />
  );
}
