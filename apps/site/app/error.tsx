"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="page">
      <header>
        <h1>This page did not load</h1>
        <p className="lede">
          <button type="button" className="plain" onClick={reset}>
            Try again
          </button>
        </p>
      </header>
    </div>
  );
}
