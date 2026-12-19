import { describe, expect, test } from "bun:test";
import {
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_VOICE,
  defaultVoiceForModel,
  GOOGLE_VOICES,
  isLocalTtsModel,
  KOKORO_VOICES,
  OPENAI_VOICES,
  speechChunks,
  splitSpeechText,
  TTS_MODELS,
  voicesForModel,
} from "./index";

function modelIds(): string[] {
  return [...TTS_MODELS];
}

describe("TTS models", () => {
  test("the default model is the self-hosted Kokoro", () => {
    expect(DEFAULT_TTS_MODEL).toBe("deniz/kokoro");
  });

  test("the default model is listed first", () => {
    expect(modelIds()[0]).toBe(DEFAULT_TTS_MODEL);
  });

  test("Google and OpenAI models are still offered", () => {
    const ids = modelIds();
    expect(ids.some((id) => id.startsWith("google/"))).toBe(true);
    expect(ids.some((id) => id.startsWith("openai/"))).toBe(true);
  });

  test("the default voice is bm_george", () => {
    expect(DEFAULT_TTS_VOICE).toBe("bm_george");
  });
});

describe("isLocalTtsModel", () => {
  test.each(["deniz/kokoro", "deniz/anything", "deniz/"])(
    "%p is local",
    (id) => {
      expect(isLocalTtsModel(id)).toBe(true);
    },
  );

  test.each([
    "openai/gpt-4o-mini-tts",
    "google/gemini-2.5-flash-preview-tts",
    "kokoro",
    "deniz",
    "Deniz/kokoro",
    " deniz/kokoro",
    "x/deniz/kokoro",
    "",
  ])("%p is not local", (id) => {
    expect(isLocalTtsModel(id)).toBe(false);
  });
});

describe("voicesForModel", () => {
  test("Kokoro offers the Kokoro voices, bm_george among them", () => {
    expect(voicesForModel("deniz/kokoro")).toEqual(KOKORO_VOICES);
    expect(voicesForModel("deniz/kokoro")).toContain("bm_george");
  });

  test("OpenAI models offer the OpenAI voices", () => {
    expect(voicesForModel("openai/gpt-4o-mini-tts")).toEqual(OPENAI_VOICES);
    expect(voicesForModel("openai/gpt-4o-mini-tts")).toContain("alloy");
  });

  test("Google models offer the Google voices", () => {
    expect(voicesForModel("google/gemini-2.5-flash-preview-tts")).toEqual(
      GOOGLE_VOICES,
    );
    expect(voicesForModel("google/gemini-2.5-flash-preview-tts")).toContain(
      "Kore",
    );
  });
});

describe("defaultVoiceForModel", () => {
  test.each([
    ["deniz/kokoro", "bm_george"],
    ["openai/gpt-4o-mini-tts", "alloy"],
    ["google/gemini-2.5-flash-preview-tts", "Kore"],
  ])("%p defaults to %p", (model, voice) => {
    expect(defaultVoiceForModel(model)).toBe(voice);
  });

  test("each model's default voice is one of its voices", () => {
    for (const id of modelIds()) {
      expect(voicesForModel(id)).toContain(defaultVoiceForModel(id));
    }
  });
});

describe("splitSpeechText", () => {
  test("keeps a long reading within the speech request limit without dropping words", () => {
    const reading = Array.from(
      { length: 800 },
      (_, index) => `Sentence ${index}.`,
    ).join(" ");
    const chunks = splitSpeechText(reading);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 2_000)).toBe(true);
    expect(chunks.join(" ")).toBe(reading);
  });

  test("handles empty and unbroken input", () => {
    expect(splitSpeechText(" \n ")).toEqual([]);
    expect(
      splitSpeechText("x".repeat(4_500)).map((part) => part.length),
    ).toEqual([2_000, 2_000, 500]);
  });
});

async function collect(parts: Iterable<string>, targets?: readonly number[]) {
  const chunks: string[] = [];
  for await (const chunk of speechChunks(parts, targets)) chunks.push(chunk);
  return chunks;
}

describe("speechChunks", () => {
  const sentences = Array.from(
    { length: 200 },
    (_, index) => `This is sentence number ${index}, which says a little.`,
  );

  test("starts with about one sentence and grows without losing words", async () => {
    const reading = sentences.join(" ");
    const chunks = await collect([reading]);
    expect(chunks[0]?.length).toBeLessThanOrEqual(160);
    expect(chunks[0]?.endsWith(".")).toBe(true);
    expect(chunks[1]?.length).toBeGreaterThan(chunks[0]?.length ?? 0);
    expect(chunks.every((chunk) => chunk.length <= 2_000)).toBe(true);
    expect(chunks.join(" ")).toBe(reading);
  });

  test("a short note is a single request", async () => {
    expect(await collect(["Buy milk.\n\nCall the bank."])).toEqual([
      "Buy milk. Call the bank.",
    ]);
  });

  test("treats a line break as a boundary so headings are not glued mid-chunk", async () => {
    const chunks = await collect(
      [`Heading without a stop\n${"word ".repeat(40)}`],
      [30, 2_000],
    );
    expect(chunks[0]).toBe("Heading without a stop");
  });

  test("text arriving in parts is re-cut across part boundaries", async () => {
    const pages = [
      `${sentences.slice(0, 7).join(" ")}\n\n`,
      sentences.slice(7, 30).join(" "),
    ];
    const chunks = await collect(pages);
    expect(chunks.join(" ")).toBe(sentences.slice(0, 30).join(" "));
    expect(chunks[0]?.length).toBeLessThanOrEqual(160);
  });

  test("joins streamed parts without inventing a break", async () => {
    expect(await collect(["Hel", "lo there.", " How are", " you?"])).toEqual([
      "Hello there. How are you?",
    ]);
  });

  test("falls back to a clause, then a word, when a sentence is too long", async () => {
    const [first] = await collect([
      `${"alpha ".repeat(20)}beta, ${"gamma ".repeat(40)}`,
    ]);
    expect(first?.endsWith("beta,")).toBe(true);
  });
});
