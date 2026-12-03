import { Button } from "../../ui/kit.tsx";
import { nextLabel } from "../../stores/agentpane/routines-state.ts";
import { useRoutines } from "./routines.ts";

/// One line per routine above the field: "every 5h · check logs and CI · next 14:00", with Cancel.
export function RoutinesLine({ machine, session }: { machine: string; session: string }) {
  const { list, cancelling, cancel, error } = useRoutines(machine, session);

  return <>{list.map(routine => <div className="ag-tasks ag-routines" key={routine.id}>
    <span title={routine.prompt}>{`${routine.schedule} · ${routine.prompt} · next ${nextLabel(routine.next)}`}</span>
    <Button look="plain" small disabled={cancelling.has(routine.id)} onClick={() => cancel(routine.id)}>Cancel</Button>
  </div>)}{error && <div className="ag-tasks ag-routines" role="alert"><span>{error}</span></div>}</>;
}
