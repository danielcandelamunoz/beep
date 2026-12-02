// Full-page view hosted by an enabled Beep plugin (#1348).
import { useStore } from "zustand";
import { createStore } from "zustand";
import { drawPage, drawTop } from "../../parts/center/nav.ts";
import { PluginViewSlot } from "../../parts/plugins/slot-view.tsx";
import { state, type CenterView, type PluginViewArg } from "../../stores/center/state.ts";
import { pluginsStore } from "../../stores/plugins/plugins-state.ts";
import { EmptyPanel } from "../../ui/kit.tsx";

const activeView = createStore<{ target: PluginViewArg | null }>(() => ({ target: null }));

pluginsStore.subscribe((now, was) => {
  if (now.views !== was.views && activeView.getState().target) drawTop();
});

export function PluginPage() {
  const target = useStore(activeView, s => s.target);
  const views = useStore(pluginsStore, s => s.views);
  if (!target) return <div className="pluginview-page"><EmptyPanel text="No plugin view selected." /></div>;

  const entry = views.find(v => v.plugin === target.plugin && v.id === target.view);
  if (!entry) {
    return (
      <div className="pluginview-page">
        <EmptyPanel title="View unavailable" text="This plugin is disabled or no longer declares this view." />
      </div>
    );
  }

  return (
    <div className="pluginview-page">
      <PluginViewSlot plugin={entry.plugin} view={entry.id} />
    </div>
  );
}

export const pluginView: CenterView<"plugin"> = {
  title() {
    const target = activeView.getState().target;
    const entry = target ? pluginsStore.getState().views.find(v => v.plugin === target.plugin && v.id === target.view) : null;
    return entry ? { title: entry.title, sub: entry.pluginName } : { title: "Plugin view" };
  },
  mount(_el, arg) {
    state.pluginView = arg;
    activeView.setState({ target: arg });
    drawPage("plugin");
  },
  unmount() {
    state.pluginView = null;
    activeView.setState({ target: null });
    drawPage("plugin", false);
  },
};
