import { bar } from "./steer-env.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createLog, disposeLog, fillLog, setUnits } from "../src/parts/session/logwindow.tsx";
import { TranscriptLog } from "../src/parts/session/log-shell-view.tsx";
import type { ActivityRow } from "../src/parts/session/activity-view.tsx";
import { createDocumentView } from "../src/ui/document-root.tsx";
import type { ChatBody } from "../src/ui/turn.ts";

globalThis.getComputedStyle = () => ({ rowGap: "0" }) as CSSStyleDeclaration;

/// A session body with an empty log React draws.
function mount() {
  bar.innerHTML = '<div id="agbody"></div>';
  const body = bar.querySelector<ChatBody>("#agbody"); assert.ok(body);
  Object.defineProperty(body, "clientHeight", { configurable: true, value: 800 });
  const w = createLog(body), view = createDocumentView(body);
  flushSync(() => view.render(createElement("div", { className: "dcoderlog", ref: w.attach }, createElement(TranscriptLog, { log: w }))));
  const log = body.querySelector<HTMLElement>(".dcoderlog"); assert.ok(log);
  return { body, log, w, done: () => { disposeLog(w); view.unmount(); } };
}

test("streaming thoughts keep their element during refresh", () => {
  const { body, log, w, done } = mount();
  const row = (text: string): ActivityRow => ({ kind: "thought", id: "1", key: "session:1", at: 1, text, content: null, ms: null, live: true, open: true });
  const units = (text: string) => [{ key: "turn", rows: () => [row(text)], prompt: null }];
  setUnits(w, units("First thought"), []); fillLog(body, false);
  const thought = log.querySelector<HTMLElement>(".dthink[data-row]");
  const text = thought?.querySelector<HTMLElement>(".kk");
  assert.ok(thought && text);
  for (let i = 0; i < 5; i++) { setUnits(w, units("First thought"), []); fillLog(body, false); }
  assert.equal(log.querySelector(".dthink[data-row]"), thought);
  assert.equal(thought.querySelector(".kk"), text);
  const selected = text.firstChild; assert.ok(selected);
  assert.equal(setUnits(w, units("First thought continues"), [selected]), false);
  assert.equal(text.textContent, "First thought");
  setUnits(w, units("First thought continues"), []);
  assert.equal(log.querySelector(".dthink[data-row]"), thought);
  assert.equal(thought.querySelector(".kk"), text);
  assert.match(text.textContent ?? "", /continues/);
  done();
  assert.equal(body.querySelector(".dthink[data-row]"), null);
});


test("tool row updates preserve its focused action and defer selected text", () => {
  const { body, log, w, done } = mount();
  const row = (target: string): ActivityRow => ({ kind: "tool", id: "2", at: 2, failed: false, open: false, artifact: null, toggle: true, keyboard: true, mark: "none", media: [], body: null, pictures: "", layout: { kind: "standard", parts: { kind: "command", verb: "Running", target, detail: "", bad: false }, tip: target, since: null } });
  const units = (target: string) => [{ key: "turn", rows: () => [row(target)], prompt: null }];
  setUnits(w, units("first"), []); fillLog(body, false);
  const tool = log.querySelector<HTMLElement>('[data-row="2"]'); assert.ok(tool);
  const text = tool.querySelector("code")?.firstChild; assert.ok(text);
  tool.focus();
  assert.equal(setUnits(w, units("second"), [text]), false);
  assert.equal(text.textContent, "first");
  assert.equal(setUnits(w, units("second"), []), true);
  assert.equal(log.querySelector('[data-row="2"]'), tool);
  assert.equal(document.activeElement, tool);
  assert.equal(tool.querySelector("code")?.textContent, "second");
  done();
});
