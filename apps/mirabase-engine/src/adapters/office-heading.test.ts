import { expect, test } from "vitest"

import { firstOfficeHeading } from "./parsers.js"

test("firstOfficeHeading never splits a surrogate pair when clipping a long heading", () => {
  const title = firstOfficeHeading(`# ${"a".repeat(79)}📆 Plan`)
  expect(title).toBe(`${"a".repeat(79)}…`)
  expect(title?.isWellFormed()).toBe(true)
  expect(firstOfficeHeading(`# ${"a".repeat(80)}📆 Plan`)).toBe(`${"a".repeat(80)}…`)
  expect(firstOfficeHeading(`# ${"a".repeat(78)}📆`)).toBe(`${"a".repeat(78)}📆`)
})
