// report/: the "Report a problem" sheet. Main file: this one; its logic is
// in report-state.ts.
import { invoke } from "../../ui/tauri.ts";
import { type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button, CopyButton, SheetHead, Spinner } from "../../ui/kit.tsx";
import { openSheet } from "../../ui/parts.tsx";
import { answerLabel, canSend, issueHint, next, PERIODS, sizeLabel, START, type Draft, type ReportEvent, type ReportState, type Sent } from "../../stores/report/report-state.ts";

interface ReportBodyProps {
  state: ReportState; title: string; opened: string | null; issueText: string | null; debug: boolean;
  update: (event: ReportEvent) => void; collect: () => void; send: () => void; back: () => void;
  retry: (button: HTMLButtonElement) => void; openIssue: (button: HTMLButtonElement) => void;
  cancel: () => void; done: () => void; startDebug: () => void; openFile: (path: string) => void; openUrl: () => void;
}

function ReportBody(p: ReportBodyProps) {
  const { state } = p;
  const reference = <div className="rp-ref"><span>{state.reference ?? ""}</span><CopyButton small text={state.reference ?? ""} /></div>;
  let body: ReactNode = null;
  switch (state.step) {
    case "form":
    case "collecting": {
      const collecting = state.step === "collecting";
      body = <>
        <div className="am-label">What happened?</div>
        <textarea className="rp-ta" autoComplete="off" autoCorrect="off" placeholder="What happened?" aria-label="What happened?" value={state.text} disabled={collecting} onChange={e => p.update({ type: "text", text: e.currentTarget.value })} />
        <div className="dchips rp-periods" role="radiogroup" aria-label="Period">{PERIODS.map(({ period, label }) =>
          <button key={period} type="button" className="dchip" role="radio" aria-checked={state.period === period} aria-pressed={state.period === period} disabled={collecting} onClick={() => p.update({ type: "period", period })}>{label}</button>)}</div>
        {collecting && <div className="am-wait rp-wait"><Spinner />Collecting from your machines</div>}
        <div className="rp-foot"><Button look="quiet" disabled={collecting} onClick={p.cancel}>Cancel</Button>
          {p.debug && <Button title="Starts a coding agent that looks into Beep and sends a report" disabled={collecting} onClick={p.startDebug}>Debug with an agent</Button>}
          <Button look="primary" disabled={collecting} onClick={p.collect}>Collect</Button></div>
      </>;
      break;
    }
    case "files":
    case "sending": {
      const draft = state.draft;
      if (draft) {
        const bytes = new Map(draft.manifest.files.map(f => [f.path, f.bytes]));
        const shown = draft.files.find(f => f.path === p.opened);
        const total = draft.manifest.files.reduce((n, f) => n + f.bytes, 0);
        body = <>
          <div className="am-label">Machines</div>
          <div className="rp-box">{draft.manifest.machines.map(m => <div className="rp-row" key={m.id}><span>{m.name}</span><span className={m.answer === "Silent" || (typeof m.answer === "object" && "Failed" in m.answer) ? "m bad" : "m"}>{answerLabel(m.answer)}</span></div>)}</div>
          <div className="am-label">Files</div>
          <div className="rp-box">{draft.files.map(f => <button type="button" className="rp-row" key={f.path} aria-current={p.opened === f.path} aria-expanded={p.opened === f.path} onClick={() => p.openFile(f.path)}><code>{f.path}</code><span className="m">{sizeLabel(bytes.get(f.path) ?? f.text.length)}</span></button>)}</div>
          {shown && <><div className="rp-pane-head"><b><code>{shown.path}</code></b><small>Read only, secrets removed</small></div><pre className="rp-pane" aria-label={shown.path}>{shown.text.split(/(\[redacted\])/).map((part, i) => i % 2 ? <span className="r" key={i}>{part}</span> : part)}</pre></>}
          <div className="rp-total"><span>Total</span><span>{sizeLabel(total)}</span></div>
          {!draft.files.length && <div className="am-msg rp-none">No machine sent anything to report.</div>}
          {state.step === "sending" && <div className="am-wait rp-wait"><Spinner />Sending</div>}
          <div className="rp-foot"><Button look="quiet" disabled={state.step === "sending"} onClick={p.cancel}>Cancel</Button><Button look="primary" disabled={!canSend(state)} onClick={p.send}>Send</Button></div>
        </>;
      }
      break;
    }
    case "sent":
      body = <>{reference}{state.gh ? <>
        <div className="am-label">Report it on GitHub too?</div>
        {p.issueText === null ? <div className="am-wait rp-wait"><Spinner />Writing the issue</div> : <pre className="rp-issue" aria-label="Issue text">{p.issueText}</pre>}
        <div className="rp-foot"><Button look="quiet" onClick={p.done}>No</Button><Button look="primary" disabled={p.issueText === null} onClick={e => p.openIssue(e.currentTarget)}>Yes</Button></div>
      </> : <div className="rp-foot"><Button look="primary" onClick={p.done}>Done</Button></div>}</>;
      break;
    case "issue":
      body = <>{reference}<div className="rp-row rp-link"><span className="m">Issue</span><code>{state.issueUrl ?? ""}</code></div><div className="rp-foot"><Button onClick={p.openUrl}>Open</Button><Button look="primary" onClick={p.done}>Done</Button></div></>;
      break;
    case "failed": {
      const hint = issueHint(state);
      body = <><div className="rp-err" role="alert">{state.error ?? ""}</div>{hint && <div className="rp-hint">{hint}</div>}<div className="rp-foot"><Button look="quiet" onClick={p.back}>Back</Button><Button look="primary" onClick={e => p.retry(e.currentTarget)}>Try again</Button></div></>;
      break;
    }
  }
  return <><SheetHead title={p.title} />{body}</>;
}

let state = START, sheet: HTMLDivElement | null = null, close: (() => void) | null = null;
let render: ((content: ReactNode, label: string) => void) | null = null;
/// The file whose text shows under the list, and the issue body before Yes.
let opened: string | null = null, issueText: string | null = null;
/// Which opening of the sheet an answer belongs to; one that arrives after
/// the sheet closed is dropped.
let opening = 0;

/// Starts a coding agent on what was typed, from the form's "Debug with an agent".
let debug: ((text: string) => void) | null = null;

/// Opens the sheet over `host`; a second call while it is open does nothing.
/// With `onDebug` the form offers "Debug with an agent", which closes the
/// sheet and hands it what was typed.
export function openReport(host: HTMLElement, onDebug?: (text: string) => void) {
  if (sheet) return;
  debug = onDebug ?? null;
  opening++;
  state = START;
  opened = issueText = null;
  ({ sheet, close, render } = openSheet("Report a problem", "am-sheet ip-sheet", { host, canClose: () => !busy(), onClose: closed }));
  draw();
  sheet.querySelector("textarea")?.focus();
}

function closed() {
  opening++;
  render = null;
  sheet = close = null;
}

function busy() {
  return state.step === "collecting" || state.step === "sending";
}

function update(event: ReportEvent) {
  state = next(state, event);
  if (sheet) draw();
}

/// `event` for an answer asked for in opening `asked`, unless the sheet closed since.
function answer(asked: number, event: ReportEvent) {
  if (asked === opening) update(event);
}

async function collect() {
  update({ type: "collect" });
  if (state.step !== "collecting") return;
  const asked = opening;

  try {
    const draft = await invoke<Draft>("report_collect", { period: state.period });
    answer(asked, { type: "collected", draft });
  } catch (e) {
    answer(asked, { type: "failed", error: String(e) });
  }
}

async function send() {
  const draft = state.draft;
  update({ type: "send" });
  if (!draft || state.step !== "sending") return;
  const asked = opening;

  try {
    const sent = await invoke<Sent>("report_send", { draft, text: state.text });
    if (asked !== opening) return;
    issueText = null;
    update({ type: "sent", reference: sent.reference, gh: sent.gh });
    if (sent.gh) loadIssueText();
  } catch (e) {
    answer(asked, { type: "failed", error: String(e) });
  }
}

/// The manifest with what was typed, as the issue says it.
function issueArgs() {
  return { manifest: { ...state.draft!.manifest, text: state.text }, reference: state.reference };
}

async function loadIssueText() {
  const asked = opening;

  try {
    const text = await invoke<string>("report_issue_text", issueArgs());
    if (asked !== opening) return;
    issueText = text;
    if (state.step === "sent") draw();
  } catch (e) {
    answer(asked, { type: "failed", error: String(e) });
  }
}

async function openIssue(b: HTMLButtonElement) {
  b.disabled = true;
  const asked = opening;

  try {
    answer(asked, { type: "issued", url: await invoke<string>("report_issue", issueArgs()) });
  } catch (e) {
    // A failure draws the same tree, so React would not clear this itself.
    b.disabled = false;
    answer(asked, { type: "failed", error: String(e) });
  }
}

/// Back from a failure; on the sent step it asks for the issue text again
/// when that was what failed.
function back() {
  update({ type: "back" });
  if (state.step === "sent" && state.gh && issueText == null) loadIssueText();
}

/// Try again on a failure: the step that failed, once more.
function retry(button: HTMLButtonElement) {
  if (state.reference && issueText == null) return back();
  if (state.reference) return void openIssue(button);
  if (state.draft) return void send();
  collect();
}

function draw() {
  if (!sheet || !render) return;
  const box = sheet, show = render;
  const title = state.step === "sent" || state.step === "issue" ? "Sent" : "Report a problem";
  flushSync(() => show(<ReportBody
    state={state} title={title} opened={opened} issueText={issueText} debug={!!debug}
    update={update} collect={collect} send={send} back={back} retry={retry} openIssue={openIssue}
    cancel={() => { if (!busy()) close?.(); }}
    done={() => close?.()}
    startDebug={() => { const typed = state.text; const start = debug; close?.(); start?.(typed); }}
    openFile={(path: string) => { opened = opened === path ? null : path; draw(); }}
    openUrl={() => { void invoke("open_url", { url: state.issueUrl }).catch(e => console.warn("opening the issue:", e)); }}
  />, title));
  const first = box.querySelector<HTMLElement>("textarea, .rp-foot .pri");
  if (first && !box.contains(document.activeElement)) first.focus();
}
