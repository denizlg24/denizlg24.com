import type { AltHandlers, AltWarmer } from "../handler-types";
import { warmTalk, wsbTalk, wsbTalkBoard } from "../social/reddit";
import {
  socialBoard,
  socialLiked,
  socialMessages,
  socialTicker,
  symbolParam,
  warmBoard,
} from "../social/stocktwits";

export const handlers: AltHandlers = {
  "stocktwits.board": () => socialBoard(),
  "stocktwits.liked": () => socialLiked(),
  "stocktwits.ticker": (p) => socialTicker(symbolParam(p)),
  "stocktwits.posts": (p) =>
    socialMessages(p.has("symbol") ? symbolParam(p) : null),
  "wsb.talk": (p) =>
    p.has("symbol") ? wsbTalk(symbolParam(p)) : wsbTalkBoard(),
};

export const warmers: AltWarmer[] = [
  { name: "stocktwits", everyMs: 5 * 60_000, run: warmBoard },
  { name: "wsb-talk", everyMs: 15 * 60_000, run: warmTalk },
];
