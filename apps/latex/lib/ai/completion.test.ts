import { describe, expect, test } from "bun:test";
import { tidyCompletion, worthCompleting } from "@/lib/ai/completion";

describe("tidyCompletion", () => {
  test.each([
    ["plain text", "world", "Hello ", "", "world"],
    ["a space that separates words", " world", "Hello", "", " world"],
    ["LaTeX quotes", "``quoted'' text", "He said ", "", "``quoted'' text"],
    [
      "line breaks and indentation inside",
      "one\n  \\item two",
      "\\item ",
      "",
      "one\n  \\item two",
    ],
  ])("%s is returned as is", (_, answer, before, after, expected) => {
    expect(tidyCompletion(answer, before, after)).toBe(expected);
  });

  test.each(["Hello ", "Hello\n", "Hello\t"])(
    "a leading space is dropped after %j",
    (before) => {
      expect(tidyCompletion(" world", before, "")).toBe("world");
    },
  );

  test("trailing whitespace is removed", () => {
    expect(tidyCompletion("world. \n\n", "Hello ", "")).toBe("world.");
  });

  test.each([
    ["without a language", "```\n\\item two\n```"],
    ["with a language", "```latex\n\\item two\n```"],
    ["followed by a line break", "```tex\n\\item two\n```\n"],
  ])("fences %s are removed", (_, answer) => {
    expect(tidyCompletion(answer, "\\item one\n", "")).toBe("\\item two");
  });

  test.each(["<cursor/>big world", "big <cursor/>world", "big world<cursor/>"])(
    "the cursor marker is removed from %j",
    (answer) => {
      expect(tidyCompletion(answer, "Hello ", "")).toBe("big world");
    },
  );

  test.each([
    [
      "all of the text before",
      "The quick brown fox",
      "The quick brown ",
      "fox",
    ],
    ["only its end", "quick brown fox", "The quick brown ", "fox"],
    ["it up to a word's end", "quick brown fox", "The quick brown", " fox"],
    ["exactly four characters", "this one", "I like this", " one"],
    ["a phrase said twice", "test test passes", "a test test", " passes"],
  ])(
    "a beginning that repeats %s is dropped",
    (_, answer, before, expected) => {
      expect(tidyCompletion(answer, before, "")).toBe(expected);
    },
  );

  test.each([
    ["the cat", "I see the"],
    ["of it", "a lot of "],
  ])(
    "three shared characters at the beginning are kept: %j",
    (answer, before) => {
      expect(tidyCompletion(answer, before, "")).toBe(answer);
    },
  );

  test.each([
    ["x is a real number.", " number. Then", "x is a real"],
    ["alpha)]}$", ")]}$ holds", "alpha"],
    ["two\n\\end{itemize}", "\n\\end{itemize}\nNext", "two"],
    ["two\n\\end{itemize}\n", "\n\\end{itemize}\nNext", "two"],
  ])(
    "an ending that repeats the text after is dropped: %j",
    (answer, after, expected) => {
      expect(tidyCompletion(answer, "Let ", after)).toBe(expected);
    },
  );

  test("three shared characters at the end are kept", () => {
    expect(tidyCompletion("alpha)]}", "Let ", ")]} holds")).toBe("alpha)]}");
  });

  test.each([
    ["nothing", "", "Hello ", ""],
    ["only whitespace", " \n\t ", "Hello", ""],
    ["only a marker", "<cursor/>", "Hello ", ""],
    ["only fences", "```latex\n```", "Hello ", ""],
    ["only the text before", "The quick brown", "The quick brown", ""],
    ["only the text after", "jumps over", "The fox ", "jumps over it"],
    [
      "the text on both sides",
      "The fox jumps over",
      "The fox ",
      "jumps over it",
    ],
  ])("an answer with %s gives nothing", (_, answer, before, after) => {
    expect(tidyCompletion(answer, before, after)).toBe("");
  });

  test.each([
    ["repeats that word", "go to that", "I went ", "that is", "go to "],
    ["does not repeat it", "very ", "It was ", "good", "very "],
    ["starts with a digit", "about ", "I ate ", "3 apples", "about "],
    ["starts with an accented letter", "un ", "C'est ", "état", "un "],
  ])(
    "a trailing space is kept before a word when the answer %s",
    (_, answer, before, after, expected) => {
      expect(tidyCompletion(answer, before, after)).toBe(expected);
    },
  );

  test("no space is invented before a word", () => {
    expect(tidyCompletion("un", "It was ", "known")).toBe("un");
  });

  test.each(["", " good", "\nNext", ".", "}", "$", "\\emph{x}"])(
    "a trailing space is removed before %j",
    (after) => {
      expect(tidyCompletion("very ", "It was ", after)).toBe("very");
    },
  );

  test.each([
    ["only spaces", "   "],
    ["a space and the word after", " that"],
    ["a marker and a space", "<cursor/> "],
  ])("%s before a word gives nothing", (_, answer) => {
    expect(tidyCompletion(answer, "I went", "that is")).toBe("");
  });

  test("a fenced answer that repeats both sides leaves only what is new", () => {
    expect(
      tidyCompletion(
        "```latex\n\\item one\n\\item two<cursor/>\n\\end{itemize}\n```",
        "\\begin{itemize}\n\\item one\n",
        "\n\\end{itemize}\n",
      ),
    ).toBe("\\item two");
  });
});

describe("worthCompleting", () => {
  const sentence = "The results in this section show that";

  test.each(["", "Hi", "          \n     "])(
    "almost nothing written is not enough: %j",
    (before) => {
      expect(worthCompleting(before, "")).toBe(false);
    },
  );

  test.each([
    "",
    "\n",
    "\nNext line",
    "}",
    "]",
    ")",
    "$",
    ")}$ ] ",
    "  ",
    "}\nNext",
  ])("a sentence followed by %j is worth completing", (after) => {
    expect(worthCompleting(sentence, after)).toBe(true);
  });

  test.each(["word", " word", "} word", "word\n"])(
    "a sentence followed by %j on its line is not",
    (after) => {
      expect(worthCompleting(sentence, after)).toBe(false);
    },
  );
});
