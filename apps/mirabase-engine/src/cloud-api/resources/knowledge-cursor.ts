import { createHash } from "node:crypto"

import { ATTENTION_KINDS, parseKnowledgeItemId, type AttentionKind } from "../../knowledge/model.js"
import type { FactGroup, ItemsQuery, KnowledgeAttentionItem, KnowledgeItem, KnowledgeTable } from "../knowledge-view.js"
import { queryError } from "./developer-page.js"

/**
 * Keyset cursors for `GET /v2/spaces/:space_id/knowledge/items` (#743).
 *
 * `kc1.<offset>.<digest>` indexed into the freshly recomputed list, so forgetting or removing an item before the
 * cursor silently skipped the next live item. `kc2.<base64url-json>.<digest>` stores the sort key of the last item
 * consumed so the next page resumes at the first item strictly after it in the same sort order. Legacy `kc1` cursors
 * are still accepted (and used as a fallback when a statement key would make the cursor too long).
 */

const MAX_CURSOR_CHARS = 1024
const ATTENTION_ORDER = new Map<AttentionKind, number>(ATTENTION_KINDS.map((kind, index) => [kind, index]))

type CursorAnchor =
  | { readonly k: "fs"; readonly i: number; readonly f: number; readonly s: string }
  | { readonly k: "fr"; readonly l: string; readonly id: string }
  | { readonly k: "t"; readonly p: string | null; readonly e: string; readonly x: number }
  | { readonly k: "a"; readonly a: AttentionKind; readonly e: string }

export type KnowledgeCursor =
  | { readonly kind: "offset"; readonly offset: number }
  | { readonly kind: "keyset"; readonly anchor: CursorAnchor }

export type ListItem = KnowledgeItem | FactGroup

/** Digest binding a cursor to one Space and query, so a cursor of another query is refused rather than misread. */
export function knowledgeQueryDigest(spaceId: string, query: ItemsQuery): string {
  return createHash("sha256").update(JSON.stringify([spaceId, query])).digest("hex").slice(0, 12)
}

function invalidCursor(): never {
  throw queryError("cursor does not belong to this query", "cursor")
}

function expectedAnchorKind(query: ItemsQuery): CursorAnchor["k"] {
  if (query.type === "fact") return query.sort === "recent" ? "fr" : "fs"
  return query.type === "table" ? "t" : "a"
}

function isValidAnchor(value: unknown, expected: CursorAnchor["k"]): value is CursorAnchor {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record["k"] !== expected) return false
  switch (expected) {
    case "fs":
      return typeof record["i"] === "number" && Number.isInteger(record["i"]) && record["i"] >= 0
        && typeof record["f"] === "number" && Number.isInteger(record["f"]) && record["f"] >= 0
        && typeof record["s"] === "string"
    case "fr":
      return typeof record["l"] === "string" && typeof record["id"] === "string"
    case "t":
      return (record["p"] === null || typeof record["p"] === "string")
        && typeof record["e"] === "string"
        && typeof record["x"] === "number" && Number.isInteger(record["x"]) && record["x"] >= 0
    case "a":
      return typeof record["a"] === "string" && ATTENTION_ORDER.has(record["a"] as AttentionKind)
        && typeof record["e"] === "string"
  }
}

export function parseKnowledgeCursor(cursor: string | undefined, digest: string, query: ItemsQuery): KnowledgeCursor | undefined {
  if (cursor === undefined) return undefined
  if (cursor.length > MAX_CURSOR_CHARS) invalidCursor()
  const v1 = /^kc1\.(\d{1,5})\.([0-9a-f]{12})$/u.exec(cursor)
  if (v1 !== null) {
    if (v1[2] !== digest) invalidCursor()
    return { kind: "offset", offset: Number(v1[1]) }
  }
  const v2 = /^kc2\.([A-Za-z0-9_-]+)\.([0-9a-f]{12})$/u.exec(cursor)
  if (v2 === null || v2[2] !== digest) invalidCursor()
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(v2[1] ?? "", "base64url").toString("utf8"))
  } catch {
    invalidCursor()
  }
  if (!isValidAnchor(parsed, expectedAnchorKind(query))) invalidCursor()
  return { kind: "keyset", anchor: parsed }
}

function sheetIndexOf(table: KnowledgeTable): number {
  const parsed = parseKnowledgeItemId(table.id)
  return parsed?.type === "table" ? parsed.sheet : 0
}

function compareTextAsc(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareNullablePathAsc(left: string | null, right: string | null): number {
  if (left === right) return 0
  if (left === null) return 1
  if (right === null) return -1
  return compareTextAsc(left, right)
}

function isAfterAnchor(item: ListItem, anchor: CursorAnchor): boolean {
  switch (anchor.k) {
    case "fs": {
      const fact = item as FactGroup
      return (anchor.i - fact.independent || anchor.f - fact.files || fact.statement_key.localeCompare(anchor.s)) > 0
    }
    case "fr": {
      const fact = item as FactGroup
      return (anchor.l.localeCompare(fact.latest) || fact.id.localeCompare(anchor.id)) > 0
    }
    case "t": {
      const table = item as KnowledgeTable
      return (
        compareNullablePathAsc(table.path ?? null, anchor.p)
        || compareTextAsc(table.entry_id, anchor.e)
        || (sheetIndexOf(table) - anchor.x)
      ) > 0
    }
    case "a": {
      const attention = item as KnowledgeAttentionItem
      return (
        (ATTENTION_ORDER.get(attention.kind) ?? 0) - (ATTENTION_ORDER.get(anchor.a) ?? 0)
        || attention.entry_id.localeCompare(anchor.e)
      ) > 0
    }
  }
}

export function startIndexForCursor(items: readonly ListItem[], cursor: KnowledgeCursor | undefined): number {
  if (cursor === undefined) return 0
  if (cursor.kind === "offset") return cursor.offset
  const { anchor } = cursor
  if (anchor.k === "t") {
    // Table order comes from PostgreSQL (`ORDER BY path NULLS LAST, e.id, sheet_index`), whose collation can differ
    // from code-unit comparison; resume right after the exact row when it is still present.
    const exact = items.findIndex((item) => {
      const table = item as KnowledgeTable
      return table.entry_id === anchor.e && sheetIndexOf(table) === anchor.x
    })
    if (exact >= 0) return exact + 1
  }
  const next = items.findIndex((item) => isAfterAnchor(item, anchor))
  return next >= 0 ? next : items.length
}

function anchorOf(item: ListItem, query: ItemsQuery): CursorAnchor {
  if (query.type === "fact") {
    const fact = item as FactGroup
    return query.sort === "recent"
      ? { k: "fr", l: fact.latest, id: fact.id }
      : { k: "fs", i: fact.independent, f: fact.files, s: fact.statement_key }
  }
  if (query.type === "table") {
    const table = item as KnowledgeTable
    return { k: "t", p: table.path ?? null, e: table.entry_id, x: sheetIndexOf(table) }
  }
  const attention = item as KnowledgeAttentionItem
  return { k: "a", a: attention.kind, e: attention.entry_id }
}

/** Encodes the cursor after `lastItem` (falling back to `kc1` offset only if the anchor exceeds `MAX_CURSOR_CHARS`). */
export function nextKnowledgeCursor(lastItem: ListItem, nextOffset: number, digest: string, query: ItemsQuery): string {
  const payload = Buffer.from(JSON.stringify(anchorOf(lastItem, query)), "utf8").toString("base64url")
  const encoded = `kc2.${payload}.${digest}`
  return encoded.length <= MAX_CURSOR_CHARS ? encoded : `kc1.${String(nextOffset)}.${digest}`
}

/** Index inside `page` of the last item actually returned (handles both budget truncation and dropped fact details). */
export function consumedInPage(
  page: readonly ListItem[],
  kept: readonly KnowledgeItem[],
  cut: boolean,
  queryType: ItemsQuery["type"],
): number {
  if (!cut) return page.length
  const lastKept = kept.at(-1)
  if (lastKept === undefined) return 0
  const index = page.findIndex((entry) => queryType === "fact"
    ? (entry as FactGroup).id === (lastKept as { readonly memory_id: string }).memory_id
    : (entry as KnowledgeItem).id === lastKept.id)
  return index >= 0 ? index + 1 : kept.length
}