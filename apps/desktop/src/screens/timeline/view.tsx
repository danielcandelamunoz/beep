// The command center's Timeline page: horizontal Gantt of PRs, CI runs, and active agent sessions.
import type { CenterView } from "../../stores/center/state.ts";
import { drawPage } from "../../parts/center/nav.ts";
import { loadTimeline } from "../../parts/timeline/timeline-controller.ts";
import { TimelineScreen } from "./timeline-view.tsx";

export function TimelinePage() {
  return <TimelineScreen />;
}

export const timelineView: CenterView<"timeline"> = {
  title() {
    return { title: "Timeline", sub: "Pull requests, checks, and agent sessions on one clock" };
  },
  mount() {
    drawPage("timeline");
    void loadTimeline(false);
  },
  unmount() {
    drawPage("timeline", false);
  },
};
