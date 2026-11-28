const forgotten = new Set<string>();
const lastJson = new Map<string, string>();
const PREFIX = "beep.projectView.";
export function viewKey(machine: string, session: string) { return `${machine}\n${session}`; }
export function readView(key: string): unknown {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) { lastJson.delete(key); return null; }
    lastJson.set(key, raw);
    return JSON.parse(raw);
  } catch { return null; }
}
export function writeView(key: string, value: unknown) {
  if ([...forgotten].some(session => (key === session || key.startsWith(session + ":")))) return;
  try {
    const raw = JSON.stringify(value);
    if (lastJson.get(key) === raw) return;
    localStorage.setItem(PREFIX + key, raw);
    lastJson.set(key, raw);
  } catch { /* Storage may be full. */ }
}
export function forgetView(machine: string, session: string) {
  const key = viewKey(machine, session);
  forgotten.add(key);
  for (const name of [...lastJson.keys()]) if (name === key || name.startsWith(key + ":")) lastJson.delete(name);
  try {
    for (const name of Object.keys(localStorage)) if ((name === PREFIX + key || name.startsWith(PREFIX + key + ":"))) localStorage.removeItem(name);
  } catch { /* Storage may be unavailable. */ }
}

