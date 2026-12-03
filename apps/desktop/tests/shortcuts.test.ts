import test from "node:test";
import assert from "node:assert/strict";
import { filterShortcuts } from "../src/ui/shortcuts.ts";

const sections = [
  { title: "Editing", rows: [{ keys: "⌥←", does: "Word back" }, { keys: "⌥→", does: "Word forward" }, { keys: "⌘K", does: "Search" }] },
  { title: "Review", rows: [{ keys: "a", does: "Accept" }, { keys: "x", does: "Dismiss" }] },
  { title: "Navigation", rows: [{ keys: "r", does: "Review" }] },
];

test("the filter matches words and keys, and drops sections with no row", () => {
  assert.deepEqual(filterShortcuts(sections, "word"), [{ title: "Editing", rows: sections[0].rows.slice(0, 2) }]);
  assert.deepEqual(filterShortcuts(sections, "⌘k"), [{ title: "Editing", rows: [sections[0].rows[2]] }]);
  assert.deepEqual(filterShortcuts(sections, ""), sections);
  assert.deepEqual(filterShortcuts(sections, "zzzz"), []);
});

test("a section title keeps all its rows", () => {
  assert.deepEqual(filterShortcuts(sections, "review"), [sections[1], sections[2]]);
});
