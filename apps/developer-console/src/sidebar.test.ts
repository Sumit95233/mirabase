import assert from "node:assert/strict"
import test from "node:test"

import { iconOf } from "./shell/sidebar.ts"

test("iconOf ignores inherited Object.prototype property names", () => {
  assert.equal(iconOf("constructor"), "settings")
  assert.equal(iconOf("toString"), "settings")
  assert.equal(iconOf("valueOf"), "settings")
  assert.equal(iconOf("/files"), "/files")
  assert.equal(iconOf("/"), "/")
  assert.equal(iconOf("missing"), "settings")
})
