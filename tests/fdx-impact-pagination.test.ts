import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { fdxIntelligenceSchema } from "../server/schemas/tools.js";

const schema = z.object(fdxIntelligenceSchema);
const request = {
  workspace_id: "fixture",
  action: "impact",
  mode: "compact",
  paths: ["src/root.ts"],
  direction: "in",
  limit: 200,
  offset: 201,
  snapshot: "a".repeat(64),
};

test("compact impact continuation preserves pagination and snapshot", () => {
  const parsed = schema.parse(request);
  assert.equal(parsed.mode, "compact");
  assert.equal(parsed.limit, 200);
  assert.equal(parsed.offset, 201);
  assert.equal(parsed.snapshot, request.snapshot);
  assert.equal(schema.parse({ ...request, action: "impact_v2" }).offset, 201);
});

test("impact continuation rejects invalid offset and snapshot", () => {
  assert.equal(schema.safeParse({ ...request, offset: 0 }).success, false);
  assert.equal(schema.safeParse({ ...request, snapshot: "not-a-snapshot" }).success, false);
  assert.equal(schema.safeParse({ ...request, mode: "unknown" }).success, false);
});
