import test from "node:test";
import assert from "node:assert/strict";
import { picTile } from "../src/parts/session/pic-state.ts";

const name = "image-0123456789abcdef";

test("a picture read by key draws the same tile loading and loaded", () => {
  // The row it is in is drawn from this html: a change would draw the row again.
  const asked = picTile(name, undefined, undefined);
  assert.equal(picTile(name, undefined, Promise.resolve(null)), asked);
  assert.equal(picTile(name, undefined, "data:image/jpeg;base64,AAAA"), asked);
  assert.ok(!asked.includes("src="));
  assert.ok(asked.includes('data-key="0123456789abcdef"'));
});

test("original paths survive thumbnail rendering with HTML attributes escaped", () => {
  const tile = picTile(name, undefined, undefined, '/srv/project/a "quoted" & detailed.png');
  assert.ok(tile.includes('data-original="/srv/project/a &quot;quoted&quot; &amp; detailed.png"'));
  assert.ok(tile.includes('data-key="0123456789abcdef"'));
});
