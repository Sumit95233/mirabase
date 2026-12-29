import { expect, test } from "vitest"

import { classifierConfidence } from "./content-attribution.js"

test("classifierConfidence accepts whole numbers and decimals in [0, 1]", () => {
  expect(classifierConfidence(0)).toBe(0)
  expect(classifierConfidence(0.6)).toBe(0.6)
  expect(classifierConfidence(1)).toBe(1)
  expect(classifierConfidence("0")).toBe(0)
  expect(classifierConfidence(" 0.75 ")).toBe(0.75)
  expect(classifierConfidence(".5")).toBe(0.5)
  expect(classifierConfidence("1.")).toBe(1)
  expect(classifierConfidence("1e-2")).toBe(0.01)
})

test("classifierConfidence rejects trailing text, percentages, ratios, and out-of-range values", () => {
  for (const bad of ["0.5/10", "0.85%", "0.9abc", "0.5 (low)", "", "   ", "NaN", "Infinity", "-0.1", "1.1", "85", -0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
    expect(classifierConfidence(bad), String(bad)).toBeUndefined()
  }
})
