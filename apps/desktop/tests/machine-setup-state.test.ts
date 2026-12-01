import test from "node:test";
import assert from "node:assert/strict";
import {
  agentRow,
  gitRow,
  initialSetupState,
  needsNodeForAny,
  orderedAgents,
  pendingAgents,
  readSharedTokens,
  readyForAgents,
  suggestedAgents,
  type SetupMachine,
} from "../src/stores/machines/setup-state.ts";

const envWith = (tools: string[], logins: { tool: string; signed_in: boolean; account: string | null }[] = [], os = "linux") => ({
  os,
  tools: tools.map(name => ({ name, version: "1.2.3" })),
  logins,
});

const host = (id: string, tools: string[], logins: { tool: string; signed_in: boolean; account: string | null }[] = [], os = "linux"): SetupMachine => ({
  id,
  name: id,
  online: true,
  can_host: true,
  env: envWith(tools, logins, os),
});

test("suggests coding agents installed on other machines, falling back to Claude Code and Codex", () => {
  const fresh = host("new-box", ["git", "python3"]);
  const main = host("build-box", ["git", "node", "claude", "codex", "agy", "opencode", "pi", "flsh"]);
  const phone: SetupMachine = { id: "phone", name: "Phone", online: true, can_host: false, env: null };

  assert.deepEqual(suggestedAgents("new-box", [fresh, main, phone]), {
    agents: ["claude", "codex", "agy", "opencode", "pi", "flsh"],
    fromOthers: true,
  });

  // Only agents from other machines count, not the target machine itself.
  assert.deepEqual(suggestedAgents("build-box", [fresh, main, phone]), {
    agents: ["claude", "codex"],
    fromOthers: false,
  });

  const partial = host("laptop", ["claude", "opencode"]);
  const picked = suggestedAgents("new-box", [fresh, partial]);
  assert.deepEqual(picked, { agents: ["claude", "opencode"], fromOthers: true });
  assert.deepEqual(orderedAgents(picked.agents), ["claude", "opencode", "codex", "agy", "pi", "flsh"]);
});

test("derives missing, Node requirement, shared token, adapter, and sign-in row states", () => {
  const bare = host("new-box", ["git"]);
  const state = initialSetupState(bare, { claude: true, codex: false });

  assert.deepEqual(agentRow(state, "claude"), { kind: "missing", needsNode: false });
  assert.deepEqual(agentRow(state, "codex"), { kind: "missing", needsNode: true });
  assert.deepEqual(agentRow(state, "agy"), { kind: "missing", needsNode: false });
  assert.equal(needsNodeForAny(state, ["claude", "agy"]), false);
  assert.equal(needsNodeForAny(state, ["claude", "codex"]), true);

  // Installed Claude with a shared Beep token is ready without local sign-in.
  const withClaude = initialSetupState(host("new-box", ["git", "claude"]), { claude: true, codex: false });
  assert.deepEqual(agentRow(withClaude, "claude"), { kind: "beep_token", version: "1.2.3", label: "Beep token" });
  assert.equal(readyForAgents(withClaude, ["claude"]), true);

  // Installed Codex without a shared key or local login asks to sign in.
  const withCodex = initialSetupState(
    host("new-box", ["git", "node", "codex"], [{ tool: "codex", signed_in: false, account: null }]),
    { claude: false, codex: false },
  );
  assert.deepEqual(agentRow(withCodex, "codex"), { kind: "signed_out", version: "1.2.3" });
  assert.deepEqual(pendingAgents(withCodex, ["codex"]), ["codex"]);

  // An installing adapter takes precedence over sign-in until ready.
  const configuring = initialSetupState(
    { ...host("new-box", ["git", "node", "codex"]), adapters: [{ agent: "codex", failed: null }] },
    { claude: false, codex: true },
  );
  assert.deepEqual(agentRow(configuring, "codex"), { kind: "configuring" });

  // A failed adapter surfaces its error for retry.
  const badAdapter = initialSetupState(
    { ...host("new-box", ["git", "node", "codex"]), adapters: [{ agent: "codex", failed: "network error" }] },
    { claude: false, codex: true },
  );
  assert.deepEqual(agentRow(badAdapter, "codex"), { kind: "adapter_failed", reason: "network error" });
  assert.deepEqual(pendingAgents(badAdapter, ["codex"]), ["codex"]);
});

test("Git row reports auto-install availability by OS and parses shared tokens safely", () => {
  assert.deepEqual(gitRow(initialSetupState(host("linux-box", [], [], "linux"))), {
    kind: "missing",
    canAutoInstall: false,
  });
  assert.deepEqual(gitRow(initialSetupState(host("mac-box", [], [], "macos"))), {
    kind: "missing",
    canAutoInstall: true,
  });
  assert.deepEqual(readSharedTokens(null), { claude: false, codex: false });
  assert.deepEqual(readSharedTokens({ claude: { last4: "1234", unreadable: false }, codex_key: { last4: "9999", unreadable: true } }), {
    claude: true,
    codex: false,
  });
});
