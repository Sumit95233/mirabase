import { describe, expect, test } from "vitest"

import { knowledgeItemId } from "../../knowledge/model.js"
import type { FactGroup, ItemsQuery, KnowledgeAttentionItem, KnowledgeTable } from "../knowledge-view.js"
import {
  consumedInPage, knowledgeQueryDigest, nextKnowledgeCursor, parseKnowledgeCursor, startIndexForCursor,
} from "./knowledge-cursor.js"

const SPACE = "spc_test"
const SOURCES: ItemsQuery = { type: "fact", q: "ships", sort: "sources" }
const RECENT: ItemsQuery = { type: "fact", sort: "recent" }
const TABLE: ItemsQuery = { type: "table", sort: "sources" }
const ATTENTION: ItemsQuery = { type: "attention", sort: "sources" }

function fact(id: string, statement: string, extra: Partial<FactGroup> = {}): FactGroup {
  return {
    id, statement_key: statement.toLowerCase(), text: statement, kind: "workflow", status: "confirmed",
    entry_ids: [`ent_${id}`], member_ids: [id], latest: "2026-10-01T00:00:00.000Z", files: 1, independent: 1,
    ...extra,
  }
}

function pageAll<T extends FactGroup | KnowledgeTable | KnowledgeAttentionItem>(
  initial: readonly T[],
  mutateAfterPageOne: (items: readonly T[]) => readonly T[],
  query: ItemsQuery,
  limit = 1,
): readonly string[] {
  const digest = knowledgeQueryDigest(SPACE, query)
  const seen: string[] = []
  let list = initial
  let cursor: string | undefined
  for (let round = 0; round < 10; round += 1) {
    const start = startIndexForCursor(list, parseKnowledgeCursor(cursor, digest, query))
    const page = list.slice(start, start + limit)
    seen.push(...page.map((item) => item.id))
    const nextOffset = start + page.length
    if (nextOffset >= list.length || page.length === 0) break
    cursor = nextKnowledgeCursor(page[page.length - 1]!, nextOffset, digest, query)
    if (round === 0) list = mutateAfterPageOne(list)
  }
  return seen
}

describe("knowledge-cursor", () => {
  const alpha = fact("mem_1", "Alpha ships on 2019-10-01")
  const bravo = fact("mem_2", "Bravo ships on 2019-10-02")
  const charlie = fact("mem_3", "Charlie ships on 2019-10-03")
  const ordered = [alpha, bravo, charlie]

  test("continues cleanly when no item changes", () => {
    expect(pageAll(ordered, (items) => items, SOURCES)).toEqual(["mem_1", "mem_2", "mem_3"])
  })

  test("does not skip Bravo when Alpha is forgotten after page 1 (#743)", () => {
    expect(pageAll(ordered, (items) => items.filter((item) => item.id !== "mem_1"), SOURCES)).toEqual(["mem_1", "mem_2", "mem_3"])
  })

  test("continues with Charlie when Bravo is forgotten after page 1", () => {
    expect(pageAll(ordered, (items) => items.filter((item) => item.id !== "mem_2"), SOURCES)).toEqual(["mem_1", "mem_3"])
  })

  test("stops cleanly when all remaining items are forgotten after page 1", () => {
    expect(pageAll(ordered, (items) => [items[0]!], SOURCES)).toEqual(["mem_1"])
    expect(pageAll(ordered, () => [], SOURCES)).toEqual(["mem_1"])
  })

  test("handles sort=recent when the first result is removed", () => {
    const recent = [
      fact("mem_a", "Newest", { latest: "2026-10-03T00:00:00.000Z" }),
      fact("mem_b", "Middle", { latest: "2026-10-02T00:00:00.000Z" }),
      fact("mem_c", "Oldest", { latest: "2026-10-01T00:00:00.000Z" }),
    ]
    expect(pageAll(recent, (items) => items.slice(1), RECENT)).toEqual(["mem_a", "mem_b", "mem_c"])
  })

  test("handles sort=sources when independent counts differ", () => {
    const bySources = [
      fact("mem_1", "Zeta", { independent: 3, files: 3 }),
      fact("mem_2", "Alpha", { independent: 2, files: 2 }),
      fact("mem_3", "Beta", { independent: 2, files: 1 }),
      fact("mem_4", "Gamma", { independent: 1, files: 1 }),
    ]
    expect(pageAll(bySources, (items) => items.slice(1), SOURCES)).toEqual(["mem_1", "mem_2", "mem_3", "mem_4"])
  })

  test("handles table cursors with nulls-last paths and deleted anchors", () => {
    const ids = [1, 2, 3].map((n) => knowledgeItemId({ type: "table", entryId: `ent_${String(n)}`, sheet: 0 }))
    const tables: KnowledgeTable[] = [
      { id: ids[0]!, type: "table", entry_id: "ent_1", version_id: "v1", path: "/a.csv", rows: 1, columns: 1, column_names: ["x"], header_detected: true },
      { id: ids[1]!, type: "table", entry_id: "ent_2", version_id: "v1", path: "/b.csv", rows: 1, columns: 1, column_names: ["x"], header_detected: true },
      { id: ids[2]!, type: "table", entry_id: "ent_3", version_id: "v1", rows: 1, columns: 1, column_names: ["x"], header_detected: true },
    ]
    expect(pageAll(tables, (items) => items.slice(1), TABLE)).toEqual(ids)
    const withNull: KnowledgeTable[] = [
      { id: ids[0]!, type: "table", entry_id: "ent_1", version_id: "v1", path: "/a.csv", rows: 1, columns: 1, column_names: ["x"], header_detected: true },
      { id: ids[1]!, type: "table", entry_id: "ent_2", version_id: "v1", rows: 1, columns: 1, column_names: ["x"], header_detected: true },
    ]
    expect(pageAll(withNull, (items) => items.slice(1), TABLE)).toEqual([ids[0]!, ids[1]!])
  })

  test("handles attention cursors when the first item resolves", () => {
    const ids = [
      knowledgeItemId({ type: "attention", kind: "failed", entryId: "ent_1" }),
      knowledgeItemId({ type: "attention", kind: "failed", entryId: "ent_2" }),
      knowledgeItemId({ type: "attention", kind: "superseded", entryId: "ent_3" }),
    ]
    const items: KnowledgeAttentionItem[] = [
      { id: ids[0]!, type: "attention", kind: "failed", entry_id: "ent_1", links: { entry: "/e1", processing: "/p1" } },
      { id: ids[1]!, type: "attention", kind: "failed", entry_id: "ent_2", links: { entry: "/e2", processing: "/p2" } },
      { id: ids[2]!, type: "attention", kind: "superseded", entry_id: "ent_3", links: { entry: "/e3", processing: "/p3" } },
    ]
    expect(pageAll(items, (rows) => rows.slice(1), ATTENTION)).toEqual(ids)
  })

  test("accepts legacy kc1 offset cursors and falls back when a statement key exceeds cursor length", () => {
    const digest = knowledgeQueryDigest(SPACE, SOURCES)
    expect(startIndexForCursor(ordered, parseKnowledgeCursor(`kc1.1.${digest}`, digest, SOURCES))).toBe(1)
    const huge = fact("mem_h", "x".repeat(800))
    expect(nextKnowledgeCursor(alpha, 1, digest, SOURCES).length).toBeLessThanOrEqual(1024)
    const fallback = nextKnowledgeCursor(huge, 2, digest, SOURCES)
    expect(fallback).toBe(`kc1.2.${digest}`)
    expect(parseKnowledgeCursor(fallback, digest, SOURCES)).toEqual({ kind: "offset", offset: 2 })
  })

  test("rejects mismatched digests, wrong anchor kinds, and malformed cursors", () => {
    const digest = knowledgeQueryDigest(SPACE, SOURCES)
    const recentDigest = knowledgeQueryDigest(SPACE, RECENT)
    const sourcesCursor = nextKnowledgeCursor(alpha, 1, digest, SOURCES)
    expect(() => parseKnowledgeCursor("kc1.5.000000000000", digest, SOURCES)).toThrow("cursor does not belong to this query")
    expect(() => parseKnowledgeCursor(sourcesCursor, recentDigest, RECENT)).toThrow("cursor does not belong to this query")
    expect(() => parseKnowledgeCursor(`kc2.${Buffer.from(JSON.stringify({ k: "fr", l: "x", id: "y" })).toString("base64url")}.${digest}`, digest, SOURCES))
      .toThrow("cursor does not belong to this query")
    expect(() => parseKnowledgeCursor(`kc2.not-json!.${digest}`, digest, SOURCES)).toThrow("cursor does not belong to this query")
  })

  test("consumedInPage tracks the last kept fact even when an earlier page entry was dropped", () => {
    const kept = [{ id: knowledgeItemId({ type: "fact", memoryId: "mem_2" }), type: "fact" as const, memory_id: "mem_2", text: "b", kind: "workflow", status: "confirmed", sources: { files: 1, independent: 1 }, dates: {} }]
    expect(consumedInPage([alpha, bravo, charlie], kept, true, "fact")).toBe(2)
    expect(consumedInPage([alpha, bravo, charlie], kept, false, "fact")).toBe(3)
  })
})