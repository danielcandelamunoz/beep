/// <reference path="../../sdk/beep.d.ts" />

interface Goal {
  title: string;
  owner: string;
  status: "on-track" | "at-risk" | "shipped";
}

const DEFAULTS: Goal[] = [
  { title: "Native OpenUI in chat", owner: "Desktop", status: "shipped" },
  { title: "Full-page plugin views", owner: "Plugins", status: "on-track" },
  { title: "Domain-scoped net fetch", owner: "Security", status: "at-risk" },
];

const KEY = "goals";

function loadGoals(): Goal[] {
  const saved = beep.store.get(KEY);
  return Array.isArray(saved) ? (saved as Goal[]) : DEFAULTS;
}

const goals = beep.state<Goal[]>(loadGoals());

function save(next: Goal[]) {
  goals.set(next);
  beep.store.set(KEY, next);
}

function escapeStr(value: string): string {
  return JSON.stringify(value);
}

function parseForm(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^-\s*([^:]+):\s*(.*)$/.exec(line.trim());
    if (match) out[match[1].trim()] = match[2].trim();
  }
  return out;
}

function toneOf(status: Goal["status"]): string {
  if (status === "shipped") return "ok";
  if (status === "at-risk") return "warn";
  return "accent";
}

function renderDashboard(): string {
  const items = goals.get();
  const shipped = items.filter((g) => g.status === "shipped").length;
  const active = items.filter((g) => g.status === "on-track").length;
  const risk = items.filter((g) => g.status === "at-risk").length;

  const lines: string[] = [
    "root = Stack([head, metrics, list, form, acts])",
    'head = Heading("Product board", "Stored locally in beep.store · edit main.ts to hot-reload")',
    "metrics = Grid([m1, m2, m3])",
    `m1 = Stat("Shipped", "${shipped}", "completed", "ok")`,
    `m2 = Stat("On track", "${active}", "in progress", "accent")`,
    `m3 = Stat("At risk", "${risk}", "needs attention", "${risk > 0 ? "warn" : "ok"}")`,
    `list = List([${items.map((_, i) => `r${i}`).join(", ")}])`,
  ];

  items.forEach((goal, i) => {
    lines.push(
      `r${i} = Row(${escapeStr(goal.title)}, ${escapeStr(goal.owner)}, ${escapeStr(goal.status)}, "${toneOf(goal.status)}")`,
    );
  });

  lines.push(
    'form = Form("add_goal", [f1, f2, f3], "Add item")',
    'f1 = Input("title", "Milestone", "", "Ship plugin fetch")',
    'f2 = Input("owner", "Area", "Desktop", "Team or crate")',
    'f3 = Select("status", "Status", ["on-track", "at-risk", "shipped"], "on-track")',
    'acts = Actions([Button("Reset sample data", @ToAssistant("reset"), "quiet")])',
  );

  return lines.join("\n");
}

function handleAction(text: string) {
  if (text === "reset") {
    save(DEFAULTS);
    return;
  }
  if (text.startsWith("Form add_goal:")) {
    const fields = parseForm(text);
    const title = (fields.title || "").trim();
    if (!title) return;
    const owner = (fields.owner || "General").trim();
    const rawStatus = fields.status;
    const status: Goal["status"] =
      rawStatus === "shipped" || rawStatus === "at-risk" ? rawStatus : "on-track";
    save([{ title, owner, status }, ...goals.get()]);
  }
}

beep.place({ slot: "view" }, ({ view }) => {
  if (view !== "overview") return null;
  return beep.openui(renderDashboard(), { onAction: handleAction });
});
