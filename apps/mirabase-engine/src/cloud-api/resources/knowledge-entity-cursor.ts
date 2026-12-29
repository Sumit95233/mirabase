import { createHash } from "node:crypto"

import type { KnowledgeEntity, KnowledgeEntityFact } from "../knowledge-entities.js"
import { queryError } from "./developer-page.js"

/**
 * Keyset cursors for knowledge entity pagination (`GET /v2/spaces/:space_id/knowledge/entities` and
 * `GET /v2/knowledge/entities/:entity_id`).
 *
 * `ke1.<offset>.<digest>` indexed into the freshly computed array, so removing or forgetting an entity or fact
 * before the cursor silently skipped the next live row. `ke2.<base64url-json>.<digest>` carries the sort key of the
 * last returned row so the next page resumes at the first row strictly after it. Legacy `ke1` cursors are still
 * accepted (and used as a fallback if an encoded entity name exceeds `MAX_CURSOR_CHARS`).
 */

const MAX_CURSOR_CHARS = 1024

type EntityAnchor =
  | { readonly k: "e"; readonly c: number; readonly n: string; readonly id: string }
  | { readonly k: "f"; readonly l: string | null; readonly id: string }

export type EntityCursor =
  | { readonly kind: "offset"; readonly offset: number }
  | { readonly kind: "keyset"; readonly anchor: EntityAnchor }

export function entityCursorDigest(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12)
}

function invalidCursor(): never {
  throw queryError("cursor does not belong to this list", "cursor")
}

function isValidAnchor(value: unknown, expected: EntityAnchor["k"]): value is EntityAnchor {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record["k"] !== expected) return false
  if (expected === "e") {
    return typeof record["c"] === "number" && Number.isInteger(record["c"]) && record["c"] >= 0
      && typeof record["n"] === "string"
      && typeof record["id"] === "string"
  }
  return (record["l"] === null || typeof record["l"] === "string") && typeof record["id"] === "string"
}

export function parseEntityCursor(cursor: string | undefined, digest: string, expected: EntityAnchor["k"]): EntityCursor | undefined {
  if (cursor === undefined) return undefined
  if (cursor.length > MAX_CURSOR_CHARS) invalidCursor()
  const v1 = /^ke1\.(\d{1,5})\.([0-9a-f]{12})$/u.exec(cursor)
  if (v1 !== null) {
    if (v1[2] !== digest) invalidCursor()
    return { kind: "offset", offset: Number(v1[1]) }
  }
  const v2 = /^ke2\.([A-Za-z0-9_-]+)\.([0-9a-f]{12})$/u.exec(cursor)
  if (v2 === null || v2[2] !== digest) invalidCursor()
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(v2[1] ?? "", "base64url").toString("utf8"))
  } catch {
    invalidCursor()
  }
  if (!isValidAnchor(parsed, expected)) invalidCursor()
  return { kind: "keyset", anchor: parsed }
}

function compareTextAsc(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function startForEntities(items: readonly KnowledgeEntity[], cursor: EntityCursor | undefined): number {
  if (cursor === undefined) return 0
  if (cursor.kind === "offset") return cursor.offset
  const anchor = cursor.anchor as Extract<EntityAnchor, { readonly k: "e" }>
  const next = items.findIndex((item) => (
    anchor.c - item.fact_count || item.name.localeCompare(anchor.n) || item.id.localeCompare(anchor.id)
  ) > 0)
  return next >= 0 ? next : items.length
}

function startForEntityFacts(items: readonly KnowledgeEntityFact[], cursor: EntityCursor | undefined): number {
  if (cursor === undefined) return 0
  if (cursor.kind === "offset") return cursor.offset
  const anchor = cursor.anchor as Extract<EntityAnchor, { readonly k: "f" }>
  const exact = items.findIndex((item) => item.memory_id === anchor.id)
  if (exact >= 0) return exact + 1
  const next = items.findIndex((item) => {
    const seen = item.last_seen_at ?? null
    if (seen === anchor.l) return compareTextAsc(item.memory_id, anchor.id) > 0
    if (seen === null) return true
    if (anchor.l === null) return false
    const utcIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u
    if (utcIso.test(seen) && utcIso.test(anchor.l)) {
      return seen < anchor.l || (seen === anchor.l && compareTextAsc(item.memory_id, anchor.id) > 0)
    }
    return Date.parse(seen) < Date.parse(anchor.l)
      || (Date.parse(seen) === Date.parse(anchor.l) && compareTextAsc(item.memory_id, anchor.id) > 0)
  })
  return next >= 0 ? next : items.length
}

function encodeAnchor(anchor: EntityAnchor, nextOffset: number, digest: string): string {
  const payload = Buffer.from(JSON.stringify(anchor), "utf8").toString("base64url")
  const encoded = `ke2.${payload}.${digest}`
  return encoded.length <= MAX_CURSOR_CHARS ? encoded : `ke1.${String(nextOffset)}.${digest}`
}

export function pageEntities(
  items: readonly KnowledgeEntity[], cursor: EntityCursor | undefined, limit: number, digest: string,
): { readonly data: readonly KnowledgeEntity[]; readonly next_cursor?: string } {
  const offset = startForEntities(items, cursor)
  const data = items.slice(offset, offset + limit)
  const end = offset + data.length
  const last = data.at(-1)
  if (end >= items.length || last === undefined) return { data }
  return { data, next_cursor: encodeAnchor({ k: "e", c: last.fact_count, n: last.name, id: last.id }, end, digest) }
}

export function pageEntityFacts(
  items: readonly KnowledgeEntityFact[], cursor: EntityCursor | undefined, limit: number, digest: string,
): { readonly data: readonly KnowledgeEntityFact[]; readonly next_cursor?: string } {
  const offset = startForEntityFacts(items, cursor)
  const data = items.slice(offset, offset + limit)
  const end = offset + data.length
  const last = data.at(-1)
  if (end >= items.length || last === undefined) return { data }
  return { data, next_cursor: encodeAnchor({ k: "f", l: last.last_seen_at ?? null, id: last.memory_id }, end, digest) }
}