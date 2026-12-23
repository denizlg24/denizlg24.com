/** The mark: requests from many callers narrowing into one engine. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden className={className} fill="none">
      <path
        d="M2 3.5h2.5c3 0 3 5.5 6 5.5M2 9h8.500M2 14.500h2.500c3 0 3-5.500 6-5.500"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="13.500" cy="9" r="2.700" fill="var(--accent)" />
    </svg>
  );
}
