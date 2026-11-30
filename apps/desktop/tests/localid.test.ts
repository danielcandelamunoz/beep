import test from "node:test";
import assert from "node:assert/strict";
import { localProjectId } from "../src/stores/project/localid.ts";

test("a project's id without a server is the UUID the mesh derives from its name", () => {
  assert.equal(localProjectId("acme/widget"), "e70faa8c-6b8b-5546-8f10-7daabf4c91a1");
  assert.equal(localProjectId("a/b"), "425b40fd-74db-548d-8f96-4fa32044d1bb");
  assert.equal(
    localProjectId("org/a-very-long-repository-name-that-goes-past-one-hash-block-of-sixty-four-bytes"),
    "06a0c67b-626b-51a2-8812-b21dd569d40e",
  );
});
