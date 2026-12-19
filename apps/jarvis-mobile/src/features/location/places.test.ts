import { describe, expect, test } from "bun:test";
import { isHere } from "./place-text";

describe("isHere", () => {
  test.each(["here", "Here", "HERE", "  HERE  ", "\there\n"])(
    "%p means the current location",
    (place) => {
      expect(isHere(place)).toBe(true);
    },
  );

  test.each(["there", "home", "here street", "where", "", "   "])(
    "%p names some other place",
    (place) => {
      expect(isHere(place)).toBe(false);
    },
  );
});
