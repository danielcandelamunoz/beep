// Drives remote installation, Node.js prerequisite setup, adapter detection,
// and remote sign-in for coding agents on a machine. Shared by Add a machine
// (when a machine joins) and the Machine detail page.
import { reason } from "../../ui/format.ts";
import { invoke as defaultInvoke, type invoke as Invoke } from "../../ui/tauri.ts";
import { MACHINES, machinesChanged, nextMachines } from "../../stores/machines/machine-store.ts";
import {
  agentRow,
  gitRow,
  hasNode,
  initialSetupState,
  needsNode,
  readSharedTokens,
  supportsRemoteSignIn,
  type AgentWork,
  type MachineSetupState,
  type SetupAgent,
  type SetupMachine,
} from "../../stores/machines/setup-state.ts";

/// How long an install step waits for the next machines push before moving on.
const PROBE_WAIT_MS = 5000;

export interface MachineSetupRun {
  get: () => MachineSetupState;
  subscribe: (listener: () => void) => () => void;
  sync: (machine: SetupMachine) => void;
  installAgent: (agent: SetupAgent) => void;
  installGit: () => void;
  retryAdapters: (agent: SetupAgent) => void;
  signIn: (agent: SetupAgent) => void;
  setUpAll: (agents: readonly SetupAgent[]) => void;
  dispose: () => void;
}

export interface MachineSetupOptions {
  invoke?: typeof Invoke;
  signIn: (machine: { id: string; name: string }, agent: SetupAgent, done: () => void) => void;
}

export function createMachineSetup(
  initialMachine: SetupMachine,
  options: MachineSetupOptions,
): MachineSetupRun {
  const runInvoke = options.invoke ?? defaultInvoke;
  const runSignIn = options.signIn;
  let machine: SetupMachine = initialMachine;
  let state: MachineSetupState = initialSetupState(initialMachine);
  let disposed = false;
  let nodeInstall: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const update = (next: Partial<MachineSetupState>) => {
    if (disposed) return;
    state = { ...state, ...next };
    emit();
  };

  const setWork = (agent: SetupAgent, work: AgentWork) =>
    update({ work: { ...state.work, [agent]: work } });

  let heard = 0;
  const applyMachine = (next: SetupMachine) => {
    machine = next;
    const nextEnv = next.env ?? null;
    const nextAdapters = next.adapters ?? [];
    if (nextEnv === state.env && nextAdapters === state.adapters) return;
    update({ env: nextEnv, adapters: nextAdapters });
  };

  const onMachines = () => {
    heard++;
    const found = MACHINES.list?.find(m => m.id === machine.id);
    if (found && !disposed) applyMachine(found);
  };
  machinesChanged.add(onMachines);

  // Read mesh-wide agent tokens once so we know when Claude Code or Codex is
  // already authenticated via Beep without prompting for per-machine sign-in.
  void runInvoke<unknown>("agent_accounts")
    .then(accounts => {
      const shared = readSharedTokens(accounts);
      if (shared.claude !== state.shared.claude || shared.codex !== state.shared.codex) {
        update({ shared });
      }
    })
    .catch(() => {});

  const waitProbe = (since: number) => (heard > since ? Promise.resolve() : nextMachines(PROBE_WAIT_MS));

  async function ensureNode(): Promise<void> {
    if (hasNode(state)) return;
    if (!nodeInstall) {
      nodeInstall = (async () => {
        await runInvoke<boolean>("machine_set_up", { machineId: machine.id, need: "node" });
        update({ nodeInstalled: true });
      })().finally(() => {
        nodeInstall = null;
      });
    }
    await nodeInstall;
  }

  async function runInstallAgent(agent: SetupAgent): Promise<boolean> {
    const current = state.work[agent].kind;
    if (current === "installing_node" || current === "installing" || current === "signing_in") return false;
    const since = heard;

    try {
      if (needsNode(agent) && !hasNode(state)) {
        setWork(agent, { kind: "installing_node" });
        await ensureNode();
        if (disposed) return false;
      }

      setWork(agent, { kind: "installing" });
      await runInvoke("agent_harness_update", { machineId: machine.id, agent });
      if (disposed) return false;

      // Also wake adapter detection on older nodes that do not trigger it from UpdateHarness.
      void runInvoke("agent_adapters_install", { machineId: machine.id }).catch(() => {});

      const nextInstalled = new Set(state.installed);
      nextInstalled.add(agent);
      update({
        installed: nextInstalled,
        work: { ...state.work, [agent]: { kind: "idle" } },
      });
      await waitProbe(since);
      return true;
    } catch (e) {
      setWork(agent, { kind: "failed", reason: reason(e) });
      return false;
    }
  }

  async function runInstallGit(): Promise<void> {
    if (state.gitWork.kind === "installing") return;
    const since = heard;
    update({ gitWork: { kind: "installing" } });

    try {
      const done = await runInvoke<boolean>("machine_set_up", { machineId: machine.id, need: "git" });
      if (disposed) return;
      if (done) update({ gitInstalled: true, gitWork: { kind: "idle" } });
      else update({ gitWork: { kind: "dialog" } });
      await waitProbe(since);
    } catch (e) {
      update({ gitWork: { kind: "failed", reason: reason(e) } });
    }
  }

  async function runRetryAdapters(agent: SetupAgent): Promise<void> {
    const since = heard;
    setWork(agent, { kind: "installing" });

    try {
      await runInvoke("agent_adapters_install", { machineId: machine.id });
      if (disposed) return;
      const cleared = state.adapters.map(a => (a.agent === agent ? { ...a, failed: null } : a));
      update({ adapters: cleared, work: { ...state.work, [agent]: { kind: "idle" } } });
      await waitProbe(since);
    } catch (e) {
      setWork(agent, { kind: "failed", reason: reason(e) });
    }
  }

  function runSignInStep(agent: SetupAgent): Promise<void> {
    return new Promise(done => {
      const since = heard;
      setWork(agent, { kind: "signing_in" });
      runSignIn({ id: machine.id, name: machine.name }, agent, () => {
        setWork(agent, { kind: "idle" });
        void waitProbe(since).then(done);
      });
    });
  }

  async function runSetUpAll(agents: readonly SetupAgent[]): Promise<void> {
    if (state.runningAll) return;
    update({ runningAll: true });

    try {
      const git = gitRow(state);
      if (git.kind === "missing" && git.canAutoInstall) {
        await runInstallGit();
        if (disposed) return;
      }

      // Install missing or failed agents first so sign-ins run back-to-back without waits.
      for (const agent of agents) {
        if (disposed) return;
        const r = agentRow(state, agent);
        if (r.kind === "missing" || r.kind === "failed") {
          await runInstallAgent(agent);
        } else if (r.kind === "adapter_failed") {
          await runRetryAdapters(agent);
        }
      }

      for (const agent of agents) {
        if (disposed) return;
        if (supportsRemoteSignIn(agent) && agentRow(state, agent).kind === "signed_out") {
          await runSignInStep(agent);
        }
      }
    } finally {
      update({ runningAll: false });
    }
  }

  return {
    get: () => state,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sync: next => {
      if (!disposed) applyMachine(next);
    },
    installAgent: agent => {
      void runInstallAgent(agent);
    },
    installGit: () => {
      void runInstallGit();
    },
    retryAdapters: agent => {
      void runRetryAdapters(agent);
    },
    signIn: agent => {
      void runSignInStep(agent);
    },
    setUpAll: agents => {
      void runSetUpAll(agents);
    },
    dispose: () => {
      disposed = true;
      machinesChanged.delete(onMachines);
    },
  };
}
