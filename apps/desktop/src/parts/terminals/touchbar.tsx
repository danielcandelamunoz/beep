// The touch key bar above the soft keyboard, for termview.ts. Drawn as in the
// phone layout.
import { createRef, type RefObject, type SyntheticEvent } from "react";
import { createDocumentScope } from "../../ui/document-root.tsx";
import { KEY_ROWS, labelKey, TermKeyState, type TermKey, type TermMod } from "../../stores/terminals/touchkeys-state.ts";

const keepFocus = (event: SyntheticEvent) => event.preventDefault();

function TouchKeys({ bar, bottom, mods, toggle, press }: { bar: RefObject<HTMLDivElement | null>; bottom: number | null; mods: ReadonlySet<TermMod>; toggle(mod: TermMod): void; press(key: TermKey): void }) {
  return <div ref={bar} className="tm-keys" hidden={bottom === null} style={bottom ? { bottom: `${bottom}px` } : undefined}
    onPointerDown={keepFocus} onMouseDown={keepFocus}>{KEY_ROWS.flat().map((label, index) => {
    if (!label) return <span key={index} />;
    const key = labelKey(label);
    return <button key={index} type="button" aria-pressed={"mod" in key ? mods.has(key.mod) : undefined}
      onClick={() => { if ("mod" in key) toggle(key.mod); else press(key.key); }}>{label}</button>;
  })}</div>;
}

interface TouchBar {
  /// Soft keyboard input, with any armed modifier applied to it.
  apply(typed: string): string;
  /// Shows the bar `bottom` pixels above the window's bottom edge, or hides it for null.
  show(bottom: number | null): void;
  height(): number;
  dispose(): void;
}

/// `send` gets the bytes of a key press.
export function makeTouchBar(send: (data: string) => void): TouchBar {
  const state = new TermKeyState();
  const scope = createDocumentScope<"bar">();
  const bar = createRef<HTMLDivElement>();
  let bottom: number | null = null;
  const toggle = (mod: TermMod) => { state.toggle(mod); paint(); };
  const press = (key: TermKey) => { const armed = state.mods.size > 0; send(state.press(key)); if (armed) paint(); };
  const paint = () => scope.set([{ slot: "bar", host: document.body, content: <TouchKeys bar={bar} bottom={bottom} mods={new Set(state.mods)} toggle={toggle} press={press} /> }]);
  paint();

  return {
    apply: typed => { const armed = state.mods.size > 0; const out = state.applyTyped(typed); if (armed && state.mods.size === 0) paint(); return out; },
    show: at => { if (at === bottom) return; bottom = at; paint(); },
    height: () => (bottom === null ? 0 : bar.current?.offsetHeight ?? 0),
    dispose: () => scope.dispose(),
  };
}
