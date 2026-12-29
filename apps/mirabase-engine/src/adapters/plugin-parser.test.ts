import { expect, test } from "vitest"

import { pluginDocument } from "./plugin-parser.js"

const FILE = { filename: "sample.ics", mime: "text/calendar", bytes: Buffer.from("x") }

test("pluginDocument never splits a surrogate pair in title or noRecallableContent", () => {
  const doc = pluginDocument("sample", FILE, { content: "hello", title: `${"x".repeat(511)}📆ok` })
  expect(doc.title).toBe("x".repeat(511))
  expect(doc.title?.isWellFormed()).toBe(true)

  const empty = pluginDocument("sample", FILE, { content: "   ", noRecallableContent: `${"x".repeat(299)}📆ok` })
  const reason = (empty.meta?.["downgrades"] as readonly string[] | undefined)?.[0]
  expect(reason).toBe("x".repeat(299))
  expect(reason?.isWellFormed()).toBe(true)
})
