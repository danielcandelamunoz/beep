import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { Button as AriaButton } from "react-aria-components/Button";
import { Menu, MenuItem, MenuTrigger } from "react-aria-components/Menu";
import { Popover } from "react-aria-components/Popover";
import { useStore } from "zustand";
import {
  formatClock,
  formatDuration,
  xAt,
  ZOOM_MAX,
  ZOOM_MIN,
  type AgentActivitySpan,
  type TimelineGroup,
  type TimelineModel,
  type TimelineRow,
  type TimelineSegment,
} from "../../stores/timeline/timeline-state.ts";
import {
  deriveTimelineModel,
  fixTimelineRow,
  loadTimeline,
  openTimelineExternal,
  openTimelineProject,
  openTimelineSession,
  runDetailKey,
  selectTimelineRow,
  setTimelineFilter,
  setTimelineZoom,
  timelineStore,
  toggleTimelineGroup,
} from "../../parts/timeline/timeline-controller.ts";
import { projectRows } from "../../stores/project/projectrows.ts";
import { Button, EmptyPanel, Spinner } from "../../ui/kit.tsx";
import { Dropdown } from "../../ui/dropdown.tsx";
import { HarnessIcon, Icon } from "../../ui/icons.tsx";
import { useDialogRef } from "../../ui/parts.tsx";
import { go } from "../../parts/center/nav.ts";

interface HoverTip {
  x: number;
  y: number;
  title: string;
  state: string;
  desc: string;
  rows: [string, string][];
}

const LEFT_COL_PX = 344;
const ALL_PROJECTS = "__all__";

/// Horizontal Gantt timeline for PRs, CI runs, and multi-machine agent sessions.
export function TimelineScreen() {
  const store = useStore(timelineStore);
  const now = useMemo(() => Date.now(), [store.version, store.refreshedAt, store.filter, store.pxPerMin]);
  const model = useMemo(() => deriveTimelineModel(store, now), [store, now]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const centeredOnce = useRef(false);
  const [tip, setTip] = useState<HoverTip | null>(null);

  const flatRows = useMemo(() => {
    const out: TimelineRow[] = [];
    for (const group of model.groups) {
      if (store.collapsed[group.id]) continue;
      out.push(...group.rows);
    }
    return out;
  }, [model.groups, store.collapsed]);

  const selectedRow = useMemo(
    () => flatRows.find(r => r.id === store.selectedId) ?? null,
    [flatRows, store.selectedId],
  );

  const centerOnNow = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const visibleCanvas = Math.max(240, el.clientWidth - LEFT_COL_PX);
    el.scrollLeft = Math.max(0, model.nowX - visibleCanvas * 0.72);
  }, [model.nowX]);

  useEffect(() => {
    if (centeredOnce.current || !model.allRowCount) return;
    centeredOnce.current = true;
    requestAnimationFrame(centerOnNow);
  }, [model.allRowCount, centerOnNow]);

  // Keyboard shortcuts when the Timeline view is active
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;

      if (e.key === "Escape" && store.selectedId) {
        e.preventDefault();
        selectTimelineRow(null);
        return;
      }
      if (e.key === "[" || e.key === "-") {
        e.preventDefault();
        setTimelineZoom(store.pxPerMin / 1.25);
        return;
      }
      if (e.key === "]" || e.key === "=") {
        e.preventDefault();
        setTimelineZoom(store.pxPerMin * 1.25);
        return;
      }
      if (e.key === "0" || e.key === "t") {
        e.preventDefault();
        centerOnNow();
        return;
      }
      if (e.key === "r") {
        e.preventDefault();
        void loadTimeline(true);
        return;
      }
      if ((e.key === "ArrowDown" || e.key === "j") && flatRows.length) {
        e.preventDefault();
        const at = flatRows.findIndex(r => r.id === store.selectedId);
        selectTimelineRow(flatRows[(at + 1) % flatRows.length]);
        return;
      }
      if ((e.key === "ArrowUp" || e.key === "k") && flatRows.length) {
        e.preventDefault();
        const at = flatRows.findIndex(r => r.id === store.selectedId);
        selectTimelineRow(flatRows[at <= 0 ? flatRows.length - 1 : at - 1]);
        return;
      }
      if (e.key === "Enter" && selectedRow) {
        e.preventDefault();
        if (!openTimelineSession(selectedRow)) openTimelineProject(selectedRow);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flatRows, selectedRow, store.pxPerMin, store.selectedId, centerOnNow]);

  const projectOptions = useMemo(() => {
    const names = new Set<string>();
    for (const p of projectRows() ?? []) names.add(p.name);
    for (const g of model.groups) for (const r of g.rows) names.add(r.project);
    return [
      { id: ALL_PROJECTS, label: "All projects" },
      ...[...names].sort((a, b) => a.localeCompare(b)).map(name => ({ id: name, label: name })),
    ];
  }, [model.groups]);

  const showSegTip = (e: MouseEvent, row: TimelineRow, seg: TimelineSegment) => {
    setTip({
      x: e.clientX,
      y: e.clientY,
      title: seg.title || seg.label || seg.kind,
      state: seg.stateLabel,
      desc: seg.desc,
      rows: [
        ["When", `${formatClock(seg.from)} to ${formatClock(seg.to)}`],
        ["Took", formatDuration(seg.to - seg.from)],
        ["Item", `${row.project} ${row.refLabel}`],
      ],
    });
  };

  const showAgentTip = (e: MouseEvent, row: TimelineRow, sp: AgentActivitySpan) => {
    if (!row.agent) return;
    setTip({
      x: e.clientX,
      y: e.clientY,
      title: `${row.agent.agent} · ${row.agent.name}`,
      state: sp.kind === "asking" ? "asking you" : sp.live ? "running" : "idle",
      desc: sp.prompt,
      rows: [
        ["When", `${formatClock(sp.from)} to ${sp.live ? "now" : formatClock(sp.to)}`],
        ["Took", formatDuration(sp.to - sp.from)],
        ["Host", row.agent.machineName],
      ],
    });
  };

  const needParts = [
    model.summary.asking ? `${model.summary.asking} asking` : "",
    model.summary.failingNoAgent ? `${model.summary.failingNoAgent} failing, no agent` : "",
    model.summary.inReview ? `${model.summary.inReview} in review` : "",
    model.summary.ready ? `${model.summary.ready} ready` : "",
  ].filter(Boolean).join(" · ");

  return <div className="tlg-screen">
    <div className="tlg-bar">
      <button
        type="button"
        className={`tlg-pill${store.filter.onlyNeedYou ? " active" : ""}`}
        aria-pressed={store.filter.onlyNeedYou}
        onClick={() => setTimelineFilter({ onlyNeedYou: !store.filter.onlyNeedYou })}
      >
        <span className={`tlg-dot ${model.summary.needYou ? "warn" : "ok"}`} />
        <b className="tlg-num">{model.summary.needYou}</b>
        <span>need you</span>
        {needParts && <span className="tlg-sub">{needParts}</span>}
      </button>

      {model.summary.nextLiveMs !== null && <div className="tlg-pill static">
        <span className="tlg-dot ship" />
        <span>Next live</span>
        <b className="tlg-num ship">{formatDuration(model.summary.nextLiveMs)}</b>
      </div>}

      <div className="tlg-pill static">
        <span className="tlg-dot ok" />
        <b className="tlg-num">{model.summary.landedCount}</b>
        <span>landed</span>
        {model.summary.lastLandedAt && <span className="tlg-sub">last {formatClock(model.summary.lastLandedAt)}</span>}
      </div>

      {model.summary.topBottleneck && <div className="tlg-dist">
        <span className="tlg-dist-bar" aria-hidden="true">
          {model.summary.distribution.ready > 0 && <i className="ok" style={{ width: `${model.summary.distribution.ready}%` }} />}
          {model.summary.distribution.shipping > 0 && <i className="ship" style={{ width: `${model.summary.distribution.shipping}%` }} />}
          {model.summary.distribution.running > 0 && <i className="run" style={{ width: `${model.summary.distribution.running}%` }} />}
          {model.summary.distribution.working > 0 && <i className="work" style={{ width: `${model.summary.distribution.working}%` }} />}
          {model.summary.distribution.failing > 0 && <i className="err" style={{ width: `${model.summary.distribution.failing}%` }} />}
        </span>
        <span>{model.summary.topBottleneck}</span>
      </div>}

      <div className="tlg-spacer" />

      <div className="tlg-ctls">
        <Dropdown
          label="Project"
          options={projectOptions}
          value={store.filter.project ?? ALL_PROJECTS}
          onChange={v => setTimelineFilter({ project: v === ALL_PROJECTS ? null : v })}
        />
        <DisplayMenu
          showAgents={store.filter.showAgents}
          showEtas={store.filter.showEtas}
          showShipped={store.filter.showShipped}
        />
        <Button look="quiet" small disabled={store.pxPerMin <= ZOOM_MIN} title="Zoom out ([)" aria-label="Zoom out" onClick={() => setTimelineZoom(store.pxPerMin / 1.25)}>-</Button>
        <Button look="quiet" small disabled={store.pxPerMin >= ZOOM_MAX} title="Zoom in (])" aria-label="Zoom in" onClick={() => setTimelineZoom(store.pxPerMin * 1.25)}>+</Button>
        <Button look="quiet" small title="Scroll to Now (0)" onClick={centerOnNow}>Now</Button>
        <Button look="quiet" small disabled={store.loading} title={store.refreshedAt ? `Refresh (r) · as of ${formatClock(store.refreshedAt)}` : "Refresh (r)"} aria-label="Refresh" onClick={() => void loadTimeline(true)}>
          {store.loading ? <Spinner dot /> : <Icon name="sync" size={12} />}
        </Button>
      </div>
    </div>

    <div className="tlg-body">
      <div className="tlg-wrap" ref={wrapRef}>
        {store.error && !model.allRowCount ? (
          <EmptyPanel
            title="Timeline unavailable"
            error
            text={<>
              <span>{store.error}</span>
              <Button look="primary" small onClick={() => void loadTimeline(true)}>Retry</Button>
            </>}
          />
        ) : !model.groups.length ? (
          store.loading ? (
            <EmptyPanel spin text="Reading pull requests, checks, and sessions…" />
          ) : (
            <EmptyPanel
              title={store.filter.onlyNeedYou ? "Nothing needs you right now" : "Nothing on the timeline yet"}
              text={<>
                <span>{store.filter.onlyNeedYou
                  ? "All open pull requests and active agent sessions are clear."
                  : "Open pull requests, CI runs, and active agent sessions across your projects appear here."}</span>
                {store.filter.onlyNeedYou
                  ? <Button look="primary" small onClick={() => setTimelineFilter({ onlyNeedYou: false })}>Show all items</Button>
                  : <Button look="primary" small onClick={() => go("projects", { project: null })}>Open Projects</Button>}
              </>}
            />
          )
        ) : (
          <GanttCanvas
            model={model}
            collapsed={store.collapsed}
            selectedId={store.selectedId}
            showAgents={store.filter.showAgents}
            onHoverSeg={showSegTip}
            onHoverAgent={showAgentTip}
            onLeave={() => setTip(null)}
          />
        )}
      </div>

      {selectedRow && <TimelineInspector row={selectedRow} />}
    </div>

    {tip && <HoverPopover tip={tip} />}
  </div>;
}

function DisplayMenu({ showAgents, showEtas, showShipped }: { showAgents: boolean; showEtas: boolean; showShipped: boolean }) {
  const dialog = useDialogRef<HTMLDivElement>();
  const selectedKeys = [
    ...(showAgents ? ["agents"] : []),
    ...(showEtas ? ["etas"] : []),
    ...(showShipped ? ["shipped"] : []),
  ];

  const onAction = (key: string | number) => {
    if (key === "agents") setTimelineFilter({ showAgents: !showAgents });
    else if (key === "etas") setTimelineFilter({ showEtas: !showEtas });
    else if (key === "shipped") setTimelineFilter({ showShipped: !showShipped });
  };

  return <MenuTrigger>
    <AriaButton className="dropdown-trigger dbtn quiet small" aria-label="Display options">
      <Icon name="sliders" size={12} />
      <span>Display</span>
      <Icon name="caretDown" />
    </AriaButton>
    <Popover ref={dialog} className="dropdown-popover" placement="bottom end" offset={6}>
      <Menu className="dropdown-menu" aria-label="Display options" selectionMode="multiple" selectedKeys={selectedKeys} onAction={onAction}>
        <MenuItem className="dropdown-option" id="agents" textValue="Agent sub-tracks">
          <span className="dropdown-check"><Icon name="check" /></span>
          <span className="dropdown-label">Agent sub-tracks</span>
        </MenuItem>
        <MenuItem className="dropdown-option" id="etas" textValue="CI duration ETAs">
          <span className="dropdown-check"><Icon name="check" /></span>
          <span className="dropdown-label">CI duration ETAs</span>
        </MenuItem>
        <MenuItem className="dropdown-option" id="shipped" textValue="Shipped runs">
          <span className="dropdown-check"><Icon name="check" /></span>
          <span className="dropdown-label">Shipped runs</span>
        </MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>;
}

function GanttCanvas({
  model,
  collapsed,
  selectedId,
  showAgents,
  onHoverSeg,
  onHoverAgent,
  onLeave,
}: {
  model: TimelineModel;
  collapsed: Partial<Record<TimelineGroup["id"], boolean>>;
  selectedId: string | null;
  showAgents: boolean;
  onHoverSeg(e: MouseEvent, row: TimelineRow, seg: TimelineSegment): void;
  onHoverAgent(e: MouseEvent, row: TimelineRow, sp: AgentActivitySpan): void;
  onLeave(): void;
}) {
  const gridStyle = { "--tlg-canvas-w": `${model.canvasWidth}px` } as CSSProperties;

  return <div className={`tlg-grid${showAgents ? "" : " no-agents"}`} style={gridStyle}>
    <div className="tlg-bg" aria-hidden="true">
      {model.ticks.map(t => <div key={t.at} className="tlg-gridv" style={{ left: t.x }} />)}
      <div className="tlg-nowline" style={{ left: model.nowX }} />
    </div>

    <div className="tlg-corner">
      <span>Workstream</span>
      <span>Status</span>
    </div>
    <div className="tlg-ruler">
      {model.pins.map(pin => (
        <span key={`${pin.at}:${pin.label}`} className="tlg-pin" style={{ left: pin.x }} title={pin.label} />
      ))}
      {model.ticks.map(t => Math.abs(t.x - model.nowX) < 30 ? null : (
        <span key={t.at} className="tlg-tick" style={{ left: t.x }}>{t.label}</span>
      ))}
      <span className="tlg-nowpill" style={{ left: model.nowX }}>{formatClock(model.now)}</span>
    </div>

    {model.groups.map(group => {
      const isCollapsed = !!collapsed[group.id];
      return <Fragment key={group.id}>
        <button
          type="button"
          className={`tlg-grp-l${isCollapsed ? " collapsed" : ""}`}
          aria-expanded={!isCollapsed}
          onClick={() => toggleTimelineGroup(group.id)}
        >
          <span className={`tlg-grp-dot ${group.tone}`} />
          <span className="tlg-grp-title">{group.title}</span>
          <span className="tlg-grp-cnt">{group.rows.length}</span>
          <span className="tlg-grp-sub">{group.summary}</span>
          <span className="tlg-grp-chev"><Icon name="twist" size={10} /></span>
        </button>
        <div className="tlg-grp-r" />

        {!isCollapsed && group.rows.map(row => {
          const selected = row.id === selectedId;
          const compact = group.compact;
          return <Fragment key={row.id}>
            <div
              className={`tlg-row-l${compact ? " compact" : ""}${selected ? " selected" : ""}`}
              role="button"
              tabIndex={0}
              aria-current={selected ? "true" : undefined}
              onClick={() => selectTimelineRow(row)}
              onDoubleClick={() => { if (!openTimelineSession(row)) openTimelineProject(row); }}
              onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectTimelineRow(row); } }}
            >
              <span className="tlg-row-ic">
                {row.agent?.working ? <Spinner dot /> : <Icon name={row.kind === "pr" ? "pr" : row.kind === "session" ? "branch" : "run"} size={13} />}
              </span>
              <span className="tlg-row-main">
                <span className="tlg-row-title" title={row.title}>{row.title}</span>
                {!compact && <span className="tlg-row-meta">
                  <span className="tlg-proj">
                    <i style={{ background: row.projectColor }} />
                    {row.refLabel}
                  </span>
                  {row.agent ? (
                    <span className="tlg-ag">
                      <HarnessIcon agent={row.agent.agent} className="tlg-ag-ic" />
                      <span>{row.kind === "session" ? row.agent.machineName : row.agent.name}</span>
                    </span>
                  ) : row.agentHint && row.agentHint !== row.statusSub ? (
                    <span className="tlg-ag none">{row.agentHint}</span>
                  ) : null}
                </span>}
              </span>
              <span className="tlg-row-st">
                <span className={`tlg-st ${row.statusTone}`}>{row.statusText}</span>
                {row.progressPct !== null && <span className="tlg-prog"><i style={{ width: `${row.progressPct}%` }} /></span>}
                {row.statusSub && <span className="tlg-st-sub">{row.statusSub}</span>}
              </span>
            </div>

            <div
              className={`tlg-row-r${compact ? " compact" : ""}${selected ? " selected" : ""}`}
              onClick={() => selectTimelineRow(row)}
            >
              {row.openedAt >= model.minAt && <span className="tlg-mdot" style={{ left: xAt(model, row.openedAt) }} />}
              {row.segments.map(seg => {
                const left = xAt(model, seg.from);
                const width = Math.max(8, xAt(model, seg.to) - left);
                return <div
                  key={seg.id}
                  className={`tlg-seg ${seg.kind}${seg.clampedLeft ? " clamped" : ""}`}
                  style={{ left, width }}
                  onMouseMove={e => onHoverSeg(e, row, seg)}
                  onMouseLeave={onLeave}
                >
                  {width > 42 ? seg.label : ""}
                </div>;
              })}
              {row.deployedAt !== null && row.deployedAt >= model.minAt && (
                <span className="tlg-mdot ship" style={{ left: xAt(model, row.deployedAt) }} />
              )}
              {row.callout && (
                <span
                  className={`tlg-callout ${row.callout.tone}`}
                  style={{ left: (row.group === "shipped" ? xAt(model, row.callout.at) : Math.max(model.nowX, xAt(model, row.callout.at))) + 8 }}
                >
                  {row.callout.text}
                </span>
              )}

              {showAgents && row.agent && row.agent.spans.length > 0 && <div className="tlg-subtrack">
                {row.agent.spans.map(sp => {
                  const left = xAt(model, sp.from);
                  const width = Math.max(8, xAt(model, sp.to) - left);
                  return <div
                    key={sp.id}
                    className={`tlg-aspan ${sp.kind}${sp.live ? " live" : ""}`}
                    style={{ left, width }}
                    onMouseMove={e => { e.stopPropagation(); onHoverAgent(e, row, sp); }}
                    onMouseLeave={onLeave}
                    onClick={e => {
                      e.stopPropagation();
                      if (!openTimelineSession(row)) selectTimelineRow(row);
                    }}
                  />;
                })}
              </div>}
            </div>
          </Fragment>;
        })}
      </Fragment>;
    })}
  </div>;
}

function TimelineInspector({ row }: { row: TimelineRow }) {
  const store = useStore(timelineStore);
  const key = row.runId !== null ? runDetailKey(row.project, row.runId, row.runHost) : null;
  const detail = key ? store.runDetails[key] : null;
  const loading = key ? !!store.detailLoading[key] : false;
  const detailError = key ? store.detailErrors[key] : null;

  return <aside className="tlg-drawer" aria-label="Timeline details">
    <div className="tlg-dhead">
      <div className="tlg-dtitle">
        <span className="tlg-dref">{row.project} · {row.refLabel}</span>
        <h3>{row.title}</h3>
      </div>
      <Button look="quiet" small aria-label="Close details" onClick={() => selectTimelineRow(null)}>
        <Icon name="close" size={12} />
      </Button>
    </div>

    <div className="tlg-dbody">
      <div className="tlg-card">
        <h4>Summary</h4>
        <div className="tlg-kv">
          <span>Project</span><span>{row.project}</span>
          {row.branch && <><span>Branch</span><span className="mono">{row.branch}</span></>}
          <span>Status</span><span className={`tlg-st ${row.statusTone}`}>{row.statusText}</span>
          <span>Agent</span><span>{row.agent ? `${row.agent.agent} (${row.agent.name}) on ${row.agent.machineName}` : row.agentHint}</span>
        </div>
      </div>

      {row.agent && <div className="tlg-card">
        <h4>Linked Session</h4>
        <div className={`tlg-turn${row.agent.asking ? " asking" : ""}`}>
          <div className="tlg-tmeta">
            <span>{row.agent.agent} · {row.agent.machineName}</span>
            <span>{row.agent.asking ? "asking you" : row.agent.working ? "running" : row.agent.status}</span>
          </div>
          <div className="tlg-ttext">{row.agent.questionText ?? row.agent.doing ?? row.agent.name}</div>
        </div>
      </div>}

      {row.runId !== null && <div className="tlg-card">
        <h4>CI Run Details</h4>
        {loading && !detail ? (
          <div className="tlg-dmuted"><Spinner dot /> Reading workflow jobs…</div>
        ) : detailError ? (
          <div className="tlg-derr">{detailError}</div>
        ) : detail ? (
          <>
            {detail.jobs.length > 0 && <div className="tlg-jobs">
              {detail.jobs.map(job => (
                <div key={job.id} className="tlg-job">
                  <span className={`tlg-dot ${job.state === "failed" ? "err" : job.state === "passed" ? "ok" : "ship"}`} />
                  <span className="tlg-jname">{job.name}</span>
                  <span className="tlg-jstate">{job.state}</span>
                </div>
              ))}
            </div>}
            {detail.log && <div className="tlg-logbox">
              <div className="tlg-loghead">{detail.log.job}{detail.log.step ? ` · ${detail.log.step}` : ""}</div>
              <pre>{detail.log.text.slice(-1200)}</pre>
            </div>}
          </>
        ) : (
          <div className="tlg-dmuted">No job details loaded yet.</div>
        )}
      </div>}
    </div>

    <div className="tlg-dfoot">
      {row.agent ? (
        <Button look="primary" small onClick={() => openTimelineSession(row)}>Open session</Button>
      ) : row.group === "failing" ? (
        <Button look="primary" small onClick={() => fixTimelineRow(row)}>Fix with agent</Button>
      ) : row.projectId ? (
        <Button look="primary" small onClick={() => openTimelineProject(row)}>Open in project</Button>
      ) : null}
      {row.url && <Button look="quiet" small onClick={() => openTimelineExternal(row)}>Open on host</Button>}
    </div>
  </aside>;
}

function HoverPopover({ tip }: { tip: HoverTip }) {
  const left = Math.min(window.innerWidth - 292, Math.max(12, tip.x + 14));
  const top = Math.min(window.innerHeight - 160, Math.max(12, tip.y + 14));
  return <div className="tlg-pop" style={{ left, top }} role="tooltip">
    <div className="tlg-pop-head">
      <b>{tip.title}</b>
      <span>{tip.state}</span>
    </div>
    {tip.desc && <div className="tlg-pop-desc">{tip.desc}</div>}
    <div className="tlg-pop-grid">
      {tip.rows.map(([k, v]) => <Fragment key={k}><span>{k}</span><span>{v}</span></Fragment>)}
    </div>
  </div>;
}
