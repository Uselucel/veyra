import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { verifiedResultJsonSchema } from "../src";

test("the published schema file matches the code", () => {
  const file = JSON.parse(readFileSync(new URL("../../../docs/schema/verified-result-v1.json", import.meta.url), "utf8"));
  expect(file).toEqual(verifiedResultJsonSchema());
});
