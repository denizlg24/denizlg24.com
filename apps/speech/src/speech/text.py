import re

_URL = re.compile(r"https?://\S+")
_MARKUP = re.compile(r"[*_`#>|~]+")
_LIST_MARK = re.compile(r"(^|\n)\s*(?:[-•]|\d+[.)])\s+")
_SPACE = re.compile(r"\s+")


def speakable(text: str) -> str:
    """What a speech engine should be handed: no markup it would pronounce."""
    text = _URL.sub("a link", text)
    text = _LIST_MARK.sub(r"\1", text)
    text = _MARKUP.sub("", text)
    return _SPACE.sub(" ", text).strip()


_CLOSERS = "\"'\u201d\u2019)\\]"
_SENTENCE_END = re.compile("[.!?\u2026][" + _CLOSERS + "]*\\s")
_CLAUSE_END = re.compile("[,;:\u2014\u2013][" + _CLOSERS + "]*\\s")


class SpeechChunker:
    """Cuts a streamed reply into synthesis requests.

    The first cut comes as early as a natural pause allows, since nothing is
    heard until it is synthesised; later chunks are cut at sentence ends
    because they are generated while earlier audio plays, and whole sentences
    keep the prosody intact.
    """

    FIRST_MIN = 16
    FIRST_FORCE = 64
    NEXT_SENTENCE_MIN = 40
    NEXT_CLAUSE_MIN = 160
    NEXT_FORCE = 260

    def __init__(self) -> None:
        self._buffer = ""
        self._emitted = 0

    def push(self, delta: str) -> list[str]:
        self._buffer += delta
        chunks: list[str] = []
        while True:
            cut = self._first_cut() if self._emitted == 0 else self._next_cut()
            if cut is None:
                break
            chunk = _collapse(self._buffer[:cut])
            self._buffer = self._buffer[cut:]
            if chunk:
                chunks.append(chunk)
                self._emitted += 1
        return chunks

    def flush(self) -> list[str]:
        rest = _collapse(self._buffer)
        self._buffer = ""
        if not rest:
            return []
        self._emitted += 1
        return [rest]

    def _first_cut(self) -> int | None:
        """The earliest pause: synthesis time grows with length, and nothing plays until it ends."""
        text = self._buffer
        ends = [
            match.end()
            for pattern in (_SENTENCE_END, _CLAUSE_END)
            for match in pattern.finditer(text)
            if match.end() >= self.FIRST_MIN or pattern is _SENTENCE_END
        ]
        if ends:
            return min(ends)
        if len(text) >= self.FIRST_FORCE:
            return _word_cut(text, self.FIRST_FORCE)
        return None

    def _next_cut(self) -> int | None:
        text = self._buffer
        sentence = _last_end(_SENTENCE_END, text, self.NEXT_SENTENCE_MIN, self.NEXT_FORCE)
        if sentence is not None:
            return sentence
        clause = _last_end(_CLAUSE_END, text, self.NEXT_CLAUSE_MIN, self.NEXT_FORCE)
        if clause is not None:
            return clause
        if len(text) >= self.NEXT_FORCE:
            return _word_cut(text, self.NEXT_FORCE)
        return None


def _word_cut(text: str, limit: int) -> int:
    space = text.rfind(" ", 0, limit)
    return space if space > limit // 2 else limit


def _last_end(pattern: re.Pattern[str], text: str, minimum: int, limit: int) -> int | None:
    """The end of the last match that leaves at least `minimum` and at most `limit` characters."""
    found: int | None = None
    for match in pattern.finditer(text):
        end = match.end()
        if end > limit:
            break
        if end >= minimum:
            found = end
    return found


def _collapse(text: str) -> str:
    return _SPACE.sub(" ", text).strip()
