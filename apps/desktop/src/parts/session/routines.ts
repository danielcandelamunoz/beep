// The routines of the open session, as its node pushes them, and Cancel for each.
import { useCallback, useEffect, useState } from "react";
import { topic } from "../../ui/mesh-events.ts";
import { TopicValues } from "../../ui/topic-values-state.ts";
import { invoke } from "../../ui/tauri.ts";
import { reason } from "../../ui/format.ts";
import { parseRoutines, type RoutineView } from "../../stores/agentpane/routines-state.ts";

/// The lists of the sessions seen lately, so one shows at once when its conversation opens again.
const lists = new TopicValues<RoutineView[]>(parseRoutines, 32);

/// The routines of `session` on `machine`, and a cancel that leaves the row to the node's next push, with why one failed.
export function useRoutines(machine: string, session: string) {
  const [list, setList] = useState<RoutineView[]>([]);
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState("");

  useEffect(() => {
    setList([]);
    setCancelling(new Set());
    setError("");
    if (!machine || !session) return;

    return lists.watch(machine, topic("routines", session), setList);
  }, [machine, session]);

  const cancel = useCallback((id: string) => {
    setCancelling(was => new Set(was).add(id));
    setError("");
    invoke("agent_cancel_routine", { machineId: machine, session, id })
      .catch(e => setError(reason(e)))
      .finally(() => setCancelling(was => { const next = new Set(was); next.delete(id); return next; }));
  }, [machine, session]);

  return { list, cancelling, cancel, error };
}
