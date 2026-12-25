import { expect, test } from "bun:test";
import { siteContentSchema } from "@repo/schemas/site";
import { sampleContent } from "./sample-content";

test("the sample content is valid site content", () => {
  expect(siteContentSchema.safeParse(sampleContent).error).toBeUndefined();
});
