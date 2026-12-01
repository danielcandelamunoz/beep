import test from "node:test";
import assert from "node:assert/strict";
import { agentRow, type SetupMachine } from "../src/stores/machines/setup-state.ts";

function makeMachine(tools: string[], logins: { tool: string; signed_in: boolean; account: string | null }[] = []): SetupMachine {
  return {
    id: "new-box",
    name: "new-box",
    online: true,
    can_host: true,
    env: {
      os: "linux",
      tools: tools.map(name => ({ name, version: "1.0.0" })),
      logins,
    },
    adapters: [],
  };
}

async function loadRunner() {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  if (!prevWin) {
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: () => {},
        removeEventListener: () => {},
        __TAURI__: {
          core: {
            invoke: async (cmd: string) => (cmd === "mesh_watch" ? new Promise(() => {}) : null),
            Channel: class {},
          },
          event: { listen: async () => () => {} },
          webviewWindow: { getCurrentWebviewWindow: () => ({ listen: async () => () => {} }) },
        },
      },
      configurable: true,
      writable: true,
    });
  }
  if (!prevDoc) {
    Object.defineProperty(globalThis, "document", {
      value: {
        visibilityState: "visible",
        hidden: false,
        hasFocus: () => true,
        addEventListener: () => {},
        removeEventListener: () => {},
        documentElement: { toggleAttribute: () => {} },
      },
      configurable: true,
      writable: true,
    });
  }
  const [mod, store] = await Promise.all([
    import("../src/screens/machines/setup-runner.ts"),
    import("../src/stores/machines/machine-store.ts"),
  ]);
  return {
    createMachineSetup: mod.createMachineSetup,
    push: (m: SetupMachine) => {
      store.MACHINES.list = [m as never];
      for (const listener of store.machinesChanged) listener();
    },
    restore: () => {
      store.MACHINES.list = null;
      if (!prevWin) Reflect.deleteProperty(globalThis, "window");
      if (!prevDoc) Reflect.deleteProperty(globalThis, "document");
    },
  };
}

test("installing Codex on a machine without Node.js auto-installs Node.js, Codex, and triggers adapters", async () => {
  const { createMachineSetup, push, restore } = await loadRunner();
  const calls: { cmd: string; args: unknown }[] = [];
  let current = makeMachine(["git"]);

  const run = createMachineSetup(current, {
    invoke: (async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === "agent_accounts") return { claude: null, codex_key: null };
      if (cmd === "machine_set_up" && args?.need === "node") {
        current = makeMachine(["git", "node"]);
        push(current);
        return true;
      }
      if (cmd === "agent_harness_update" && args?.agent === "codex") {
        current = makeMachine(["git", "node", "codex"], [{ tool: "codex", signed_in: false, account: null }]);
        push(current);
        return null;
      }
      return null;
    }) as never,
    signIn: (_m, _agent, done) => done(),
  });

  try {
    run.installAgent("codex");
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.deepEqual(
      calls.filter(c => c.cmd !== "agent_accounts"),
      [
        { cmd: "machine_set_up", args: { machineId: "new-box", need: "node" } },
        { cmd: "agent_harness_update", args: { machineId: "new-box", agent: "codex" } },
        { cmd: "agent_adapters_install", args: { machineId: "new-box" } },
      ],
    );
    assert.deepEqual(agentRow(run.get(), "codex"), { kind: "signed_out", version: "1.0.0" });
  } finally {
    run.dispose();
    restore();
  }
});

test("setUpAll installs missing agents and signs in only when no shared Beep token covers them", async () => {
  const { createMachineSetup, push, restore } = await loadRunner();
  const calls: string[] = [];
  const signedIn: string[] = [];
  let current = makeMachine(["git"]);

  const run = createMachineSetup(current, {
    invoke: (async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "agent_accounts") return { claude: { last4: "abcd", unreadable: false }, codex_key: null };
      if (cmd === "machine_set_up" && args?.need === "node") {
        calls.push("node");
        current = makeMachine([...(current.env?.tools.map(t => t.name) ?? []), "node"]);
        push(current);
        return true;
      }
      if (cmd === "agent_harness_update" && typeof args?.agent === "string") {
        calls.push(`install:${args.agent}`);
        const tools = [...(current.env?.tools.map(t => t.name) ?? []), args.agent];
        current = makeMachine(tools, [{ tool: args.agent, signed_in: false, account: null }]);
        push(current);
        return null;
      }
      return null;
    }) as never,
    signIn: (_m, agent, done) => {
      signedIn.push(agent);
      push(current);
      done();
    },
  });

  try {
    await new Promise(resolve => setTimeout(resolve, 10));
    run.setUpAll(["claude", "codex"]);
    await new Promise(resolve => setTimeout(resolve, 40));

    assert.deepEqual(calls, ["install:claude", "node", "install:codex"]);
    assert.deepEqual(signedIn, ["codex"]);
    assert.equal(agentRow(run.get(), "claude").kind, "beep_token");
  } finally {
    run.dispose();
    restore();
  }
});
