export const LOOKS = ["pixel", "simple"] as const;

export type Look = (typeof LOOKS)[number];

export const DEFAULT_LOOK: Look = "pixel";
/** Phones start on the document view unless the visitor picked a look. */
export const NARROW_DEFAULT_LOOK: Look = "simple";
export const NARROW_QUERY = "(max-width: 640px)";
export const LOOK_STORAGE_KEY = "denizlg24:look";
export const LOOK_PARAM = "look";

export function isLook(value: unknown): value is Look {
  return (
    typeof value === "string" && (LOOKS as readonly string[]).includes(value)
  );
}

export function resolveLook({
  param,
  stored,
  narrow = false,
}: {
  param: string | null | undefined;
  stored: string | null | undefined;
  narrow?: boolean;
}): Look {
  if (isLook(param)) return param;
  if (isLook(stored)) return stored;
  return narrow ? NARROW_DEFAULT_LOOK : DEFAULT_LOOK;
}

const UNLOOKED_PREFIXES = ["/admin", "/pdf-preview", "/auth"];

export function pathTakesLook(pathname: string): boolean {
  return !UNLOOKED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

// Runs inline in <head> before first paint, so it cannot import anything:
// the lists above are serialised into it.
export const lookBootScript = `(function(){var d=document.documentElement;var x=${JSON.stringify(UNLOOKED_PREFIXES)};for(var i=0;i<x.length;i++){if(location.pathname===x[i]||location.pathname.indexOf(x[i]+"/")===0)return}try{var L=${JSON.stringify(LOOKS)};var p=new URLSearchParams(location.search).get(${JSON.stringify(LOOK_PARAM)});var s=null;try{s=localStorage.getItem(${JSON.stringify(LOOK_STORAGE_KEY)})}catch(e){}var ok=L.indexOf(p)>-1;var n=false;try{n=window.matchMedia(${JSON.stringify(NARROW_QUERY)}).matches}catch(e){}var l=ok?p:L.indexOf(s)>-1?s:n?${JSON.stringify(NARROW_DEFAULT_LOOK)}:${JSON.stringify(DEFAULT_LOOK)};if(ok&&window.self===window.top){try{localStorage.setItem(${JSON.stringify(LOOK_STORAGE_KEY)},p)}catch(e){}}d.dataset.look=l}catch(e){d.dataset.look=${JSON.stringify(DEFAULT_LOOK)}}})();`;
