// The command center's Timeline view (#781): mounts the 360px Timeline column beside
// the live session pane and keeps the selected turn in window location/history.

import { drawPage } from "../../parts/center/nav.ts";
import { placeWindowParts } from "../../parts/center/window-root.tsx";
import { mountTimeline, unmountTimeline } from "../../parts/timeline/timeline-controller.ts";
import type { CenterView } from "../../stores/center/state.ts";
import { TimelineColumn, TimelinePlaceholder } from "./timeline-view.tsx";

export function TimelinePage() {
  return <TimelinePlaceholder />;
}

export const timelineView: CenterView<"timeline"> = {
  title() {
    return { title: "Timeline", sub: "Sessions and prompts across your machines" };
  },
  mount(_el, arg) {
    drawPage("timeline");
    placeWindowParts({ timeline: <TimelineColumn /> });
    return mountTimeline(arg);
  },
  unmount() {
    unmountTimeline();
    placeWindowParts({ timeline: null });
  },
};
