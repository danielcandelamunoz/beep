// Coding agent installation and setup UI shared by Add a machine (when a new
// machine joins) and the Machine detail page.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Button, Spinner } from "../../ui/kit.tsx";
import { splitFailure } from "../../ui/failbanner-view.tsx";
import { HarnessIcon } from "../../ui/icons.tsx";
import type { invoke as Invoke } from "../../ui/tauri.ts";
import { harnessName } from "../../stores/settings/providers-state.ts";
import {
  agentRow,
  busyAgents,
  gitRow,
  hasGit,
  needsNodeForAny,
  orderedAgents,
  pendingAgents,
  readyForAgents,
  suggestedAgents,
  type GitRow,
  type MachineSetupState,
  type SetupAgent,
  type SetupMachine,
  type SetupRow,
} from "../../stores/machines/setup-state.ts";
import { createMachineSetup, type MachineSetupRun } from "./setup-runner.ts";
import { openSignIn } from "./signin.tsx";

function useSetupRun(
  machine: SetupMachine,
  invoke?: typeof Invoke,
): { run: MachineSetupRun; state: MachineSetupState } {
  const run = useMemo(
    () => createMachineSetup(machine, { invoke, signIn: (m, tool, done) => openSignIn(m, tool, done) }),
    // Keyed per machine id; live updates flow through run.sync().
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [machine.id, invoke],
  );
  useEffect(() => {
    run.sync(machine);
  }, [run, machine]);
  useEffect(() => () => run.dispose(), [run]);
  const state = useSyncExternalStore(run.subscribe, run.get);
  return { run, state };
}

interface AddMachineSetupProps {
  machine: SetupMachine;
  machines: readonly SetupMachine[];
  close: () => void;
}

/// Shown in the Add a machine sheet right after a node or container joins.
export function AddMachineSetup({ machine, machines, close }: AddMachineSetupProps) {
  const { run, state } = useSetupRun(machine);
  const { agents, fromOthers } = useMemo(() => suggestedAgents(machine.id, machines), [machine.id, machines]);

  if (!state.env) {
    return <>
      <div className="am-wait"><Spinner />Checking installed tools on {machine.name}…</div>
      <div className="am-setup-foot"><Button look="primary" onClick={close}>Done</Button></div>
    </>;
  }

  const ready = readyForAgents(state, agents);
  const busy = busyAgents(state, agents);
  const pending = pendingAgents(state, agents);
  const showGit = !hasGit(state) || state.gitWork.kind !== "idle";
  const autoNode = needsNodeForAny(state, agents);
  const lead = fromOthers
    ? "Coding agents from your other machines. Settings, instructions, skills and saved tokens sync automatically."
    : "Suggested coding agents. Settings, instructions, skills and saved tokens sync automatically.";

  if (ready) {
    return <>
      <div className="am-sub">Ready to run coding agents. Settings, instructions, skills and saved tokens sync automatically.</div>
      <Button look="primary" onClick={close}>Done</Button>
    </>;
  }

  return <div className="am-setup">
    <div className="am-sub">{lead}</div>
    <div className="fr-items">
      {showGit && <GitSetupRow row={gitRow(state)} online={machine.online} disabled={busy} install={run.installGit} />}
      {agents.map(agent => (
        <AgentSetupRow
          key={agent}
          agent={agent}
          row={agentRow(state, agent)}
          online={machine.online}
          disabled={state.runningAll}
          suggested={false}
          install={() => run.installAgent(agent)}
          retryAdapter={() => run.retryAdapters(agent)}
          signIn={() => run.signIn(agent)}
        />
      ))}
    </div>
    {autoNode && <div className="am-setup-note">Node.js will be installed automatically where needed.</div>}
    <div className="am-setup-foot">
      {pending.length > 0 && (
        <Button look="primary" disabled={!machine.online || busy} onClick={() => run.setUpAll(agents)}>
          {state.runningAll ? "Setting up…" : "Set up all"}
        </Button>
      )}
      <Button look={pending.length > 0 ? "quiet" : "primary"} onClick={close}>Done</Button>
    </div>
  </div>;
}

interface MachineSetupSectionProps {
  machine: SetupMachine;
  machines: readonly SetupMachine[];
  invoke: typeof Invoke;
}

/// Shown on a hosting machine's detail page under Settings -> Machines.
export function MachineSetupSection({ machine, machines, invoke }: MachineSetupSectionProps) {
  const { run, state } = useSetupRun(machine, invoke);
  const { agents: suggested, fromOthers } = useMemo(() => suggestedAgents(machine.id, machines), [machine.id, machines]);
  const suggestedSet = useMemo(() => new Set(suggested), [suggested]);
  const allAgents = useMemo(() => orderedAgents(suggested), [suggested]);

  if (!state.env) return null;

  const busy = busyAgents(state, allAgents);
  const pendingSuggested = pendingAgents(state, suggested);
  const anyMissing = allAgents.some(agent => {
    const kind = agentRow(state, agent).kind;
    return kind === "missing" || kind === "failed";
  });
  const showGit = !hasGit(state) || state.gitWork.kind !== "idle";
  const allActionLabel = fromOthers ? "Set up suggested" : "Set up defaults";

  return <section className="ms-sec" aria-label="Coding agents">
    <div className="dset-hrow">
      <div className="dset-h">Coding agents</div>
      {machine.online && pendingSuggested.length > 0 && (
        <Button small look="primary" disabled={busy} onClick={() => run.setUpAll(suggested)}>
          {state.runningAll ? "Setting up…" : allActionLabel}
        </Button>
      )}
    </div>
    <div className="dset-box ms-box">
      <div className="ms-rows">
        {showGit && <GitSetupRow row={gitRow(state)} online={machine.online} disabled={busy} install={run.installGit} />}
        {allAgents.map(agent => {
          const r = agentRow(state, agent);
          const showSuggested = suggestedSet.has(agent) && (r.kind === "missing" || r.kind === "failed");
          return (
            <AgentSetupRow
              key={agent}
              agent={agent}
              row={r}
              online={machine.online}
              disabled={state.runningAll}
              suggested={showSuggested}
              suggestedLabel={fromOthers ? "On other machines" : "Suggested"}
              install={() => run.installAgent(agent)}
              retryAdapter={() => run.retryAdapters(agent)}
              signIn={() => run.signIn(agent)}
            />
          );
        })}
      </div>
      {machine.online && anyMissing && (
        <div className="ms-note">
          Node.js and ACP adapters install automatically. Harness settings, instructions, skills and saved tokens sync across machines.
        </div>
      )}
    </div>
  </section>;
}

function GitSetupRow({
  row,
  online,
  disabled,
  install,
}: {
  row: GitRow;
  online: boolean;
  disabled: boolean;
  install: () => void;
}) {
  const tone = row.kind === "installed" ? "ok" : row.kind === "failed" ? "bad" : "";
  const spinning = row.kind === "installing" || row.kind === "dialog";
  const label = row.kind === "installed"
    ? (row.version ? `Installed · v${row.version}` : "Installed")
    : row.kind === "installing" ? "Installing…"
    : row.kind === "dialog" ? "Finish in the system window"
    : row.kind === "failed" ? "Install failed"
    : row.canAutoInstall ? "Not installed" : "Install with system package manager";

  return <div className="fr-item ms-row">
    <div className="ms-head">
      <div className="fr-item-name">
        <b>Git</b>
        <span>Required for projects and commits</span>
      </div>
    </div>
    <div className={`fr-item-state ${tone}`}>
      {spinning && <Spinner />}
      <span>{label}</span>
      {online && ((row.kind === "missing" && row.canAutoInstall) || row.kind === "failed") && (
        <Button small disabled={disabled} aria-label={`${row.kind === "failed" ? "Retry" : "Install"}: Git`} onClick={install}>
          {row.kind === "failed" ? "Retry" : "Install"}
        </Button>
      )}
    </div>
    {row.kind === "failed" && <SetupError message={row.reason} />}
  </div>;
}

function AgentSetupRow({
  agent,
  row,
  online,
  disabled,
  suggested,
  suggestedLabel = "Suggested",
  install,
  retryAdapter,
  signIn,
}: {
  agent: SetupAgent;
  row: SetupRow;
  online: boolean;
  disabled: boolean;
  suggested: boolean;
  suggestedLabel?: string;
  install: () => void;
  retryAdapter: () => void;
  signIn: () => void;
}) {
  const name = harnessName(agent);
  const spinning = row.kind === "installing_node" || row.kind === "installing" || row.kind === "configuring" || row.kind === "signing_in";
  const tone = rowTone(row);
  const text = rowStatus(row);

  let action: { label: string; run: () => void; look?: "primary" | "secondary" } | null = null;
  if (online) {
    if (row.kind === "missing") action = { label: "Install", run: install };
    else if (row.kind === "failed") action = { label: "Retry", run: install };
    else if (row.kind === "adapter_failed") action = { label: "Retry adapter", run: retryAdapter };
    else if (row.kind === "signed_out") action = { label: "Sign in", run: signIn };
  }

  return <div className="fr-item ms-row">
    <div className="ms-head">
      <HarnessIcon agent={agent} className="ms-ic" />
      <div className="fr-item-name">
        <div className="ms-title">
          <b>{name}</b>
          {suggested && <span className="dtag">{suggestedLabel}</span>}
        </div>
        <span>{rowSub(row)}</span>
      </div>
    </div>
    <div className={`fr-item-state ${tone}`}>
      {spinning && <Spinner />}
      <span>{text}</span>
      {action && (
        <Button small disabled={disabled} aria-label={`${action.label}: ${name}`} onClick={action.run}>
          {action.label}
        </Button>
      )}
    </div>
    {(row.kind === "failed" || row.kind === "adapter_failed") && <SetupError message={row.reason} />}
  </div>;
}

function SetupError({ message }: { message: string }) {
  const failure = splitFailure(message);
  return <div className="ms-err" role="alert">
    <div className="ms-err-line">{failure.line}</div>
    {failure.details && <details className="fb-more"><summary>Details</summary><pre>{failure.details}</pre></details>}
  </div>;
}

function rowSub(row: SetupRow): string {
  if (row.kind === "missing" && row.needsNode) return "Installs Node.js automatically";
  if ((row.kind === "signed_in" || row.kind === "beep_token" || row.kind === "signed_out" || row.kind === "installed") && row.version) {
    return `v${row.version}`;
  }
  return "Coding agent";
}

function rowStatus(row: SetupRow): string {
  switch (row.kind) {
    case "installing_node": return "Installing Node.js…";
    case "installing": return "Installing…";
    case "configuring": return "Setting up adapter…";
    case "signing_in": return "Signing in…";
    case "beep_token": return `Ready · ${row.label}`;
    case "signed_in": return row.account ? `Signed in as ${row.account}` : "Signed in";
    case "signed_out": return "Not signed in";
    case "installed": return "Installed";
    case "missing": return "Not installed";
    case "adapter_failed": return "Adapter failed";
    case "failed": return "Install failed";
  }
}

function rowTone(row: SetupRow): string {
  switch (row.kind) {
    case "beep_token":
    case "signed_in":
    case "installed":
      return "ok";
    case "failed":
    case "adapter_failed":
      return "bad";
    case "missing":
    case "signed_out":
    case "installing_node":
    case "installing":
    case "configuring":
    case "signing_in":
      return "";
  }
}
