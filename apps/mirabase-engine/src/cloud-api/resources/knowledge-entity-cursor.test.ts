import { describe, expect, test } from "vitest"

import type { KnowledgeEntity, KnowledgeEntityFact } from "../knowledge-entities.js"
import { entityCursorDigest, pageEntities, pageEntityFacts, parseEntityCursor } from "./knowledge-entity-cursor.js"

const entity = (id: string, name: string, fact_count: number): KnowledgeEntity => ({ id, name, fact_count })
const entityFact = (memory_id: string, last_seen_at?: string): KnowledgeEntityFact => ({
  memory_id, space_id: "spc_1", text: memory_id, kind: "workflow", status: "confirmed",
  source: { entry_id: `ent_${memory_id}` }, ...(last_seen_at === undefined ? {} : { last_seen_at }),
})

describe("knowledge-entity-cursor", () => {
  test("does not skip the next entity when an earlier entity disappears between pages", () => {
    const digest = entityCursorDigest(["entities", "spc_1"])
    const initial = [entity("ent_1", "Alpha", 3), entity("ent_2", "Bravo", 2), entity("ent_3", "Charlie", 1)]
    const p1 = pageEntities(initial, undefined, 1, digest)
    expect(p1.data.map((row) => row.id)).toEqual(["ent_1"])
    const p2 = pageEntities(initial.slice(1), parseEntityCursor(p1.next_cursor, digest, "e"), 1, digest)
    expect(p2.data.map((row) => row.id)).toEqual(["ent_2"])
    const p3 = pageEntities(initial.slice(1), parseEntityCursor(p2.next_cursor, digest, "e"), 1, digest)
    expect(p3.data.map((row) => row.id)).toEqual(["ent_3"])
    expect(p3.next_cursor).toBeUndefined()
  })

  test("does not skip the next entity fact when the first fact is forgotten between pages", () => {
    const digest = entityCursorDigest(["entity", "ent_1", "spc_1"])
    const initial = [
      entityFact("mem_1", "2026-10-03T00:00:00.000Z"),
      entityFact("mem_2", "2026-10-02T00:00:00.000Z"),
      entityFact("mem_3"),
    ]
    const p1 = pageEntityFacts(initial, undefined, 1, digest)
    expect(p1.data.map((row) => row.memory_id)).toEqual(["mem_1"])
    const p2 = pageEntityFacts(initial.slice(1), parseEntityCursor(p1.next_cursor, digest, "f"), 1, digest)
    expect(p2.data.map((row) => row.memory_id)).toEqual(["mem_2"])
    const p3 = pageEntityFacts(initial.slice(1), parseEntityCursor(p2.next_cursor, digest, "f"), 1, digest)
    expect(p3.data.map((row) => row.memory_id)).toEqual(["mem_3"])
    expect(p3.next_cursor).toBeUndefined()
  })

  test("preserves microsecond timestamp ordering when the anchor fact is forgotten", () => {
    const digest = entityCursorDigest(["entity", "ent_1", "spc_1"])
    const initial = [
      entityFact("mem_1", "2026-10-02T00:00:00.123456Z"),
      entityFact("mem_2", "2026-10-02T00:00:00.123455Z"),
      entityFact("mem_3", "2026-10-02T00:00:00.123454Z"),
    ]
    const p1 = pageEntityFacts(initial, undefined, 1, digest)
    const p2 = pageEntityFacts(initial.slice(1), parseEntityCursor(p1.next_cursor, digest, "f"), 1, digest)
    expect(p2.data.map((row) => row.memory_id)).toEqual(["mem_2"])
  })

  test("accepts legacy ke1 cursors and falls back on oversized entity names", () => {
    const digest = entityCursorDigest(["entities", "spc_1"])
    const list = [entity("ent_1", "Alpha", 2), entity("ent_2", "Bravo", 1)]
    expect(pageEntities(list, parseEntityCursor(`ke1.1.${digest}`, digest, "e"), 1, digest).data.map((r) => r.id)).toEqual(["ent_2"])
    const huge = [entity("ent_1", "x".repeat(800), 2), entity("ent_2", "Bravo", 1)]
    expect(pageEntities(list, undefined, 1, digest).next_cursor!.length).toBeLessThanOrEqual(1024)
    expect(pageEntities(huge, undefined, 1, digest).next_cursor).toBe(`ke1.1.${digest}`)
  })

  test("rejects mismatched digest, wrong anchor kind, and malformed cursors", () => {
    const eDigest = entityCursorDigest(["entities", "spc_1"])
    const fDigest = entityCursorDigest(["entity", "ent_1", "spc_1"])
    const eCursor = pageEntities([entity("ent_1", "Alpha", 2), entity("ent_2", "Bravo", 1)], undefined, 1, eDigest).next_cursor
    expect(() => parseEntityCursor(`ke1.1.000000000000`, eDigest, "e")).toThrow("cursor does not belong to this list")
    expect(() => parseEntityCursor(eCursor, fDigest, "f")).toThrow("cursor does not belong to this list")
    expect(() => parseEntityCursor(`ke2.bad!.${eDigest}`, eDigest, "e")).toThrow("cursor does not belong to this list")
  })
})