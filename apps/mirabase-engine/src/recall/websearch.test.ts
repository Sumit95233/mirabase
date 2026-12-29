import { afterEach, expect, test, vi } from "vitest"
import { createWebSearchProviderFromEnv } from "./websearch.js"

afterEach(() => vi.unstubAllGlobals())

test("retired search credentials cannot enable the web search fallback", async () => {
  const upstream = vi.fn()
  vi.stubGlobal("fetch", upstream)
  expect(await createWebSearchProviderFromEnv({ TAVILY_API_KEY: "retired" }).search("query")).toEqual([])
  expect(upstream).not.toHaveBeenCalled()
})

test("a TinyFish failure returns empty results and calls no other provider even when old credentials remain", async () => {
  const upstream = vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }))
  vi.stubGlobal("fetch", upstream)
  expect(await createWebSearchProviderFromEnv({ TINYFISH_API_KEY: "configured", TAVILY_API_KEY: "retired" })
    .search("query")).toEqual([])
  expect(upstream).toHaveBeenCalledTimes(1)
  expect(new URL(String(upstream.mock.calls[0]?.[0])).origin).toBe("https://api.search.tinyfish.ai")
})

test("TinyFish snippet truncation never splits a surrogate pair", async () => {
  const snippet = `${"x".repeat(799)}📆ok`
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    results: [{ title: "T", url: "https://example.org", snippet }],
  }), { status: 200, headers: { "content-type": "application/json" } })))
  const [hit] = await createWebSearchProviderFromEnv({ TINYFISH_API_KEY: "configured" }).search("query")
  expect(hit?.content).toBe("x".repeat(799))
  expect(hit?.content.isWellFormed()).toBe(true)
})
