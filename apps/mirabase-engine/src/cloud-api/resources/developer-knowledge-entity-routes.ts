import type { Hono } from "hono"

import { recordAccessEvent } from "../../access/access-events.js"
import { requireCapability, type AuthServices } from "../../access/auth/index.js"
import type { Engine } from "../../engine.js"
import { answerMasksSecrets } from "../../memory/capability-switches.js"
import { parseCloudResourceId } from "../../requests/cloud-resource-input.js"
import { assertDelegatedSpaces } from "../delegation-bounds.js"
import { developerSpaceId } from "../developer-default-space.js"
import { maskedMemoryJson } from "../evidence-masking.js"
import { authenticateCloudRequest, type CloudHonoEnv } from "../http.js"
import { ENTITIES_DEFAULT_LIMIT, ENTITIES_MAX_LIMIT, listKnowledgeEntities, readKnowledgeEntity } from "../knowledge-entities.js"
import { sessionReadLease } from "./developer-knowledge-routes.js"
import { entityCursorDigest, pageEntities, pageEntityFacts, parseEntityCursor } from "./knowledge-entity-cursor.js"
import { refuseAsOf } from "../as-of/index.js"
import { assertOnlyQuery, queryError, singleQuery, type RawQuery } from "./developer-page.js"
import { requireVisibleSpace } from "./developer-space-routes.js"

/**
 * The two entity reads of the knowledge layer (`MIRABASE_KNOWLEDGE_MAP`, spec feature `knowledge-map`, owner
 * 2026-12-04): the entities of a Space and one entity with its facts. Reads only; no model call, no write except the
 * access event. Open to a console session and to a key with a metadata scope; every value passes the fact predicate
 * first (`knowledge-entities.ts`). Under a console session the list takes a retrieval slot, like the map: it covers
 * the whole Space.
 */

function limitOf(raw: RawQuery): number {
  const value = singleQuery(raw, "limit")
  if (value === undefined) return ENTITIES_DEFAULT_LIMIT
  const parsed = /^\d{1,3}$/u.test(value) ? Number(value) : Number.NaN
  if (!(parsed >= 1 && parsed <= ENTITIES_MAX_LIMIT)) throw queryError(`limit must be an integer from 1 to ${String(ENTITIES_MAX_LIMIT)}`, "limit")
  return parsed
}

export function registerDeveloperKnowledgeEntityRoutes(app: Hono<CloudHonoEnv>, engine: Engine, authServices: AuthServices): void {
  // Names, fact text and quotes leave the process with credentials masked, as the other knowledge reads do.
  const masked = <T>(body: T): T => maskedMemoryJson(body, answerMasksSecrets(engine.env))

  app.get("/v2/spaces/:space_id/knowledge/entities", async (context) => {
    const auth = await authenticateCloudRequest(context, authServices)
    requireCapability(auth, "knowledge:read")
    const raw = context.req.queries()
    // The knowledge layer describes the present: `as_of` is 422 `as_of_not_supported` under the `2026-12` contract.
    refuseAsOf(engine.env, raw)
    assertOnlyQuery(raw, ["limit", "cursor"])
    const limit = limitOf(raw)
    const spaceId = developerSpaceId(context)
    assertDelegatedSpaces(auth, [spaceId])
    await requireVisibleSpace(engine, auth, spaceId)
    const digest = entityCursorDigest(["entities", spaceId])
    const cursor = parseEntityCursor(singleQuery(raw, "cursor"), digest, "e")
    const lease = await sessionReadLease(context, engine, auth)
    let listed: Awaited<ReturnType<typeof listKnowledgeEntities>>
    try {
      listed = await listKnowledgeEntities(engine, auth, spaceId)
    } finally {
      lease?.release()
    }
    await recordAccessEvent(engine.db, auth, { action: "knowledge.entities.read", resourceKind: "space", resourceId: spaceId, spaceId })
    return context.json(masked({ space_id: spaceId, ...pageEntities(listed.entities, cursor, limit, digest), ...(listed.capped ? { capped: true } : {}) }))
  })

  app.get("/v2/knowledge/entities/:entity_id", async (context) => {
    const auth = await authenticateCloudRequest(context, authServices)
    requireCapability(auth, "knowledge:read")
    const raw = context.req.queries()
    // The knowledge layer describes the present: `as_of` is 422 `as_of_not_supported` under the `2026-12` contract.
    refuseAsOf(engine.env, raw)
    assertOnlyQuery(raw, ["space_id", "limit", "cursor"])
    const limit = limitOf(raw)
    const entityId = parseCloudResourceId(context.req.param("entity_id") ?? "", "entity_id")
    const requested = singleQuery(raw, "space_id")
    if (requested !== undefined) {
      assertDelegatedSpaces(auth, [requested])
      await requireVisibleSpace(engine, auth, requested)
    }
    const digest = entityCursorDigest(["entity", entityId, requested ?? ""])
    const cursor = parseEntityCursor(singleQuery(raw, "cursor"), digest, "f")
    const { entity, facts } = await readKnowledgeEntity(engine, auth, entityId, requested)
    await recordAccessEvent(engine.db, auth, {
      action: "knowledge.entity.read", resourceKind: "entity", resourceId: entityId, ...(requested === undefined ? {} : { spaceId: requested }),
    })
    const { data, next_cursor: next } = pageEntityFacts(facts, cursor, limit, digest)
    return context.json(masked({ ...entity, facts: data, ...(next === undefined ? {} : { next_cursor: next }) }))
  })
}
