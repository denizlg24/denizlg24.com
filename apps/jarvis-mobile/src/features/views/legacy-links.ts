/**
 * Where a link into a screen that no longer exists lands: widget taps, App
 * Intents, Spotlight results and notification URLs still carry the old
 * cockpit's paths. Most open Jarvis and ask for the matching view.
 */
export interface LegacyTarget {
  href: "/" | "/settings" | "/authenticator" | "/ai-connections";
  say: string | null;
}

type Params = Record<string, string | string[] | undefined>;

function param(params: Params, key: string): string | undefined {
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
}

const home = (say: string | null = null): LegacyTarget => ({ href: "/", say });

export function legacyTarget(pathname: string, params: Params): LegacyTarget {
  const parts = pathname.split("/").filter(Boolean);
  const [root, second, third] = parts;
  const view = param(params, "view");

  switch (root) {
    case undefined:
    case "jarvis":
      return home();
    case "today":
      return home("Show my day");
    case "calendar":
      if (second === "course" && third) return home(`Show course ${third}`);
      return home("Show my calendar");
    case "event": {
      const id = param(params, "id");
      return home(id ? `Show calendar event ${id}` : "Show my calendar");
    }
    case "money":
      if (second === "portfolio" && third)
        return home(`Show portfolio ${third}`);
      if (second === "envelope" || view === "budget")
        return home("Show my budget");
      if (view === "markets") return home("Show my watchlist");
      return home("Show my finances");
    case "inbox":
      if (second === "contact" && third) return home(`Show contact ${third}`);
      if (second === "triage" || view === "triage")
        return home("Show my triage queue");
      if (view === "comments") return home("Show comments awaiting review");
      return home("Show my inbox");
    case "hours":
    case "pay":
      return home(
        second === "pay" || root === "pay"
          ? "Show my pay"
          : "Show my hours this week",
      );
    case "more":
      switch (second) {
        case "settings":
          return { href: "/settings", say: null };
        case "authenticator":
          return { href: "/authenticator", say: null };
        case "ai-connections":
          return { href: "/ai-connections", say: null };
        case "note":
          return home(third ? `Show note ${third}` : "Show my notes");
        case "run":
          return home(third ? `Show agent run ${third}` : "Show agent tasks");
        case "memory":
          return home("Show memories to review");
        case "resources":
          return home("Show my resources");
        case "board":
          return home("Show today's board");
        case "tasks":
          return home("Show agent tasks");
        default:
          return home();
      }
    default:
      return home();
  }
}
