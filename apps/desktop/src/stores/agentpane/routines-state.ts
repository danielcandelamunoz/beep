import { clock } from "../../ui/format.ts";
import { isRecord } from "../../ui/plugin-rows.ts";

/// A routine of the open session, as its node pushes it. `next` is Unix seconds.
export interface RoutineView { id: string; session: string; prompt: string; schedule: string; next: number; created_at: number }

function isRoutine(value: unknown): value is RoutineView {
  return isRecord(value) && typeof value.id === "string" && typeof value.session === "string" && typeof value.prompt === "string"
    && typeof value.schedule === "string" && typeof value.next === "number" && typeof value.created_at === "number";
}

/// Reads a `routines.<session>` push: the unit `"Missing"` for no state, else
/// `{ Sessions: { Routines: { routines } } }`. Null for anything else, which keeps the last list.
export function parseRoutines(data: unknown): RoutineView[] | null {
  if (data === "Missing") return [];
  const reply = isRecord(data) && isRecord(data.Sessions) && isRecord(data.Sessions.Routines) ? data.Sessions.Routines : null;
  const listed = reply?.routines;

  return Array.isArray(listed) && listed.every(isRoutine) ? listed : null;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/// When a routine runs next: `14:00` today, else `Mon 09:00`.
export function nextLabel(next: number, now = new Date()) {
  const at = new Date(next * 1000);
  const time = clock(at.getTime());

  return at.toDateString() === now.toDateString() ? time : `${DAYS[at.getDay()]} ${time}`;
}
