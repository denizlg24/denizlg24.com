"use client";

import { useMemo, useState } from "react";
import { nextTokens, sampleToken } from "@/lib/model";

const SHOWN = 7;
const TONES = ["violet", "blue", "teal", "magenta", "amber"] as const;

export function NextToken({ counts }: { counts: [string, number][] }) {
  const [temperature, setTemperature] = useState(1);
  const [chosen, setChosen] = useState<string | null>(null);
  const tokens = useMemo(
    () => nextTokens(new Map(counts), temperature),
    [counts, temperature],
  );
  const word = chosen ?? tokens[0]?.token;
  const order = counts.findIndex(([token]) => token === word);
  const tone = TONES[Math.max(0, order) % TONES.length];
  const top = tokens.slice(0, SHOWN);
  const peak = top[0]?.probability ?? 1;

  return (
    <div className="model">
      <p className="completion" aria-live="polite">
        Deniz builds with <strong className={`key-${tone}`}>{word}</strong>
      </p>
      <ol className="tokens">
        {top.map(({ token, probability }) => (
          <li key={token} data-chosen={token === word || undefined}>
            <span>{token}</span>
            <span className="track">
              <span style={{ transform: `scaleX(${probability / peak})` }} />
            </span>
            <span className="num">{(probability * 100).toFixed(1)}%</span>
          </li>
        ))}
      </ol>
      <div className="controls">
        <label>
          Temperature
          <input
            type="range"
            min={0.2}
            max={3}
            step={0.1}
            value={temperature}
            onChange={(event) => setTemperature(Number(event.target.value))}
          />
          <output className="num">{temperature.toFixed(1)}</output>
        </label>
        <button
          type="button"
          className="button"
          onClick={() => setChosen(sampleToken(tokens, Math.random()) ?? null)}
        >
          Sample next word
        </button>
      </div>
      <p className="note">
        A real softmax, over a very small training set: the tags on the projects
        below.
      </p>
    </div>
  );
}
