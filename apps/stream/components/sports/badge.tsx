export function Badge({
  src,
  className = "size-6",
}: {
  src: string | null;
  className?: string;
}) {
  return src ? (
    <img
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className={`shrink-0 object-contain ${className}`}
    />
  ) : (
    <span aria-hidden className={`shrink-0 ${className}`} />
  );
}
