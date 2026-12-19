import random
import re

import pytest

from speech.text import SpeechChunker, speakable

# speakable


@pytest.mark.parametrize(
    ("raw", "spoken"),
    [
        ("**Bold** and _italic_ words", "Bold and italic words"),
        ("Run `bun test` now", "Run bun test now"),
        ("# Heading", "Heading"),
        ("### Deep heading", "Deep heading"),
        ("> quoted line", "quoted line"),
        ("a | b | c", "a b c"),
        ("~~struck~~ out", "struck out"),
        ("***very*** __strong__", "very strong"),
    ],
)
def test_speakable_strips_markdown_symbols(raw: str, spoken: str) -> None:
    assert speakable(raw) == spoken


@pytest.mark.parametrize(
    ("raw", "spoken"),
    [
        ("See https://example.com/docs for more", "See a link for more"),
        ("Open http://localhost:3000/a?b=1&c=2 now", "Open a link now"),
        ("Read https://example.com/some_path_here today", "Read a link today"),
        ("https://a.example and https://b.example", "a link and a link"),
    ],
)
def test_speakable_replaces_urls_with_a_link(raw: str, spoken: str) -> None:
    assert speakable(raw) == spoken


@pytest.mark.parametrize(
    ("raw", "spoken"),
    [
        ("- milk\n- eggs\n- bread", "milk eggs bread"),
        ("• milk\n• eggs", "milk eggs"),
        ("1. first\n2. second", "first second"),
        ("1) first\n2) second", "first second"),
        ("Shopping:\n- milk\n- eggs", "Shopping: milk eggs"),
        ("Steps:\n10. last one", "Steps: last one"),
    ],
)
def test_speakable_strips_list_markers_at_line_starts(raw: str, spoken: str) -> None:
    assert speakable(raw) == spoken


def test_speakable_collapses_whitespace_and_trims() -> None:
    assert speakable("  one\n\ntwo\t three \r\n four  ") == "one two three four"


@pytest.mark.parametrize(
    "prose",
    [
        "It is nineteen degrees in Lisbon, sir.",
        "Version 3.5 shipped on Friday; nothing broke.",
        "The score was 5 - 3 at half time.",
        "Call me at 10. Then we leave.",
        "Is it raining? Yes!",
        "",
    ],
)
def test_speakable_leaves_plain_prose_unchanged(prose: str) -> None:
    assert speakable(prose) == prose


# SpeechChunker helpers


def _collapse(text: str) -> str:
    return " ".join(text.split())


def _words(text: str) -> list[str]:
    return re.findall(r"\S+\s*", text)


def _stream(pieces: list[str]) -> tuple[list[str], list[str]]:
    chunker = SpeechChunker()
    pushed: list[str] = []
    for piece in pieces:
        pushed.extend(chunker.push(piece))
    return pushed, chunker.flush()


def _chunks(text: str) -> list[str]:
    pushed, flushed = _stream(_words(text))
    return pushed + flushed


LONG_REPLY = (
    "Good morning, sir. The meeting with the design team moved to Friday at ten. "
    "Anna will join remotely from Porto because her train was cancelled.\n\n"
    "The agenda is unchanged: budget, hiring, and the launch date. "
    "Lunch is booked for noon at the usual place — they confirmed by email. "
    "I also renewed the domain, which was due to expire on the 3rd of next month; "
    "the invoice is in your inbox. Version 3.5 of the app passed review. "
    "Nothing else needs your attention today!"
)

RUN_ON = " ".join(
    ["the quick brown fox jumps over the lazy dog and keeps running across the field"] * 12
)


# SpeechChunker: conservation


@pytest.mark.parametrize(
    "text",
    [
        "Yes, sir. It is done. ",
        LONG_REPLY,
        RUN_ON,
        "Short",
        "One. Two. Three.",
        "Line one\nline two\n\n  line three  ",
    ],
)
def test_chunks_reassemble_the_input_word_by_word(text: str) -> None:
    assert " ".join(_chunks(text)) == _collapse(text)


@pytest.mark.parametrize("seed", range(20))
def test_chunks_reassemble_the_input_under_arbitrary_splits(seed: int) -> None:
    rng = random.Random(seed)
    text = LONG_REPLY + " " + RUN_ON
    cuts = sorted(rng.sample(range(1, len(text)), 60))
    pieces = [text[a:b] for a, b in zip([0, *cuts], [*cuts, len(text)], strict=True)]
    pushed, flushed = _stream(pieces)
    assert " ".join(pushed + flushed) == _collapse(text)


def test_chunks_reassemble_the_input_character_by_character() -> None:
    pushed, flushed = _stream(list(LONG_REPLY))
    assert " ".join(pushed + flushed) == _collapse(LONG_REPLY)


@pytest.mark.parametrize("text", [LONG_REPLY, RUN_ON, "Yes, sir. It is done. "])
def test_chunks_are_trimmed_and_never_empty(text: str) -> None:
    for chunk in _chunks(text):
        assert chunk
        assert chunk == chunk.strip()


# SpeechChunker: boundaries need trailing whitespace


def test_punctuation_at_end_of_buffer_does_not_cut() -> None:
    chunker = SpeechChunker()
    assert chunker.push("Yes, sir.") == []
    assert chunker.push(" It") == ["Yes, sir."]


def test_decimal_point_is_not_a_sentence_end() -> None:
    chunker = SpeechChunker()
    assert chunker.push("The value is 3.") == []
    assert chunker.push("5 today. ") == ["The value is 3.5 today."]


def test_abbreviation_at_end_of_buffer_does_not_cut() -> None:
    chunker = SpeechChunker()
    assert chunker.push("Hello Mr.") == []


# SpeechChunker: first chunk


def test_first_chunk_ends_at_first_sentence() -> None:
    pushed, flushed = _stream(_words("Yes, sir. It is done. "))
    assert pushed == ["Yes, sir."]
    assert flushed == ["It is done."]


def test_short_sentence_still_ends_first_chunk() -> None:
    chunks = _chunks("Done. The lights in the living room are off now, sir.")
    assert chunks[0] == "Done."


def test_first_chunk_ends_at_clause_after_sixteen_characters() -> None:
    text = (
        "Sunny and nineteen degrees this afternoon, sir. "
        "Rain arrives tonight around nine, so take an umbrella."
    )
    assert _chunks(text)[0] == "Sunny and nineteen degrees this afternoon,"


def test_early_clause_does_not_end_first_chunk() -> None:
    text = "Well, sir, the meeting moved to Friday. Anna will join remotely from Porto."
    assert _chunks(text)[0] == "Well, sir, the meeting moved to Friday."


@pytest.mark.parametrize(
    ("text", "first"),
    [
        (
            "Three things are on the list: milk, eggs, and bread from the bakery.",
            "Three things are on the list:",
        ),
        (
            "The train was delayed by an hour; you will arrive at nine tonight.",
            "The train was delayed by an hour;",
        ),
        (
            "The forecast for today — rain until noon, then clear skies all evening.",
            "The forecast for today —",
        ),
        (
            "The forecast for today \u2013 rain until noon, then clear skies all evening.",
            "The forecast for today \u2013",
        ),
    ],
)
def test_first_chunk_ends_at_other_clause_marks(text: str, first: str) -> None:
    assert _chunks(text)[0] == first


def test_first_chunk_is_emitted_during_streaming_not_at_flush() -> None:
    chunker = SpeechChunker()
    emitted: list[str] = []
    for word in _words("Sunny and nineteen degrees this afternoon, sir. Rain arrives"):
        emitted.extend(chunker.push(word))
    assert emitted[:1] == ["Sunny and nineteen degrees this afternoon,"]


def test_unpunctuated_first_chunk_is_forced_at_a_word_boundary_by_64_chars() -> None:
    words = _words(RUN_ON)
    longest = max(len(word) for word in words)
    chunker = SpeechChunker()
    pushed_chars = 0
    first: list[str] = []
    for word in words:
        pushed_chars += len(word)
        first = chunker.push(word)
        if first:
            break
    assert first, "no chunk was emitted while streaming a run-on reply"
    assert pushed_chars <= 64 + longest + 1
    head = first[0]
    assert len(head) <= 64
    assert len(head) >= 32
    assert head.split() == RUN_ON.split()[: len(head.split())]


# SpeechChunker: later chunks


def test_later_streamed_chunks_end_at_sentences_and_are_at_least_40_chars() -> None:
    text = (
        "Yes, sir. The meeting moved to Friday. Anna will join remotely. "
        "The agenda is unchanged. Lunch is booked for noon. "
        "I sent the invite to everyone. Is there anything else? "
        "Nothing else needs your attention today."
    )
    pushed, flushed = _stream(_words(text))
    assert pushed[0] == "Yes, sir."
    later = pushed[1:]
    assert later, "no later chunk was emitted while streaming"
    for chunk in later:
        assert len(chunk) >= 40, chunk
        assert chunk[-1] in ".!?", chunk
    assert len(flushed) <= 1
    assert " ".join(pushed + flushed) == _collapse(text)


@pytest.mark.parametrize("text", [LONG_REPLY, RUN_ON, ("word, " * 200).strip()])
def test_no_chunk_exceeds_260_chars(text: str) -> None:
    for chunk in _chunks(text):
        assert len(chunk) <= 260, len(chunk)


def test_short_tail_is_held_until_flush() -> None:
    chunker = SpeechChunker()
    pushed: list[str] = []
    for word in _words("Yes, sir. Done. Ok. "):
        pushed.extend(chunker.push(word))
    assert pushed == ["Yes, sir."]
    assert chunker.flush() == ["Done. Ok."]


# SpeechChunker: flush


def test_flush_returns_remaining_text_as_one_trimmed_chunk() -> None:
    chunker = SpeechChunker()
    assert chunker.push("  Hello there ") == []
    assert chunker.flush() == ["Hello there"]


def test_flush_on_empty_chunker_returns_nothing() -> None:
    assert SpeechChunker().flush() == []


def test_flush_on_whitespace_only_returns_nothing() -> None:
    chunker = SpeechChunker()
    chunker.push("   \n ")
    assert chunker.flush() == []


def test_flush_empties_the_chunker() -> None:
    chunker = SpeechChunker()
    chunker.push("Hello there")
    assert chunker.flush() == ["Hello there"]
    assert chunker.flush() == []
