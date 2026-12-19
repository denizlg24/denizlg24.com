import { z } from "zod";

/**
 * Views Jarvis puts on the phone's screen. The voice model writes small ones
 * itself (`show_view`); the server's composer writes data-dense ones
 * (`compose_view`). Both validate against this one tree, which the phone
 * renders natively. Unions are plain `z.union` (JSON Schema `anyOf`), which
 * the realtime model handles better than `oneOf`.
 */

const short = (max: number) => z.string().max(max);

export const jarvisToneSchema = z
  .enum(["neutral", "positive", "negative", "warning", "accent"])
  .describe("Colour hint: positive green, negative red, warning orange.");
export type JarvisTone = z.infer<typeof jarvisToneSchema>;

/**
 * What a tap does: `say` speaks the text to Jarvis as if he said it (starting
 * a session when none is live); `url` opens a link or app URL scheme.
 */
export const jarvisViewActionSchema = z.union([
  z.object({ say: short(500) }),
  z.object({ url: short(2_000) }),
]);
export type JarvisViewAction = z.infer<typeof jarvisViewActionSchema>;

const symbol = short(60).describe("SF Symbol name, e.g. calendar, envelope.");

export const jarvisViewBlockSchema = z.union([
  z.object({ type: z.literal("heading"), text: short(120) }),
  z.object({
    type: z.literal("text"),
    text: short(2_000),
    tone: z.enum(["primary", "secondary", "tertiary"]).optional(),
  }),
  z.object({
    type: z.literal("stats"),
    items: z
      .array(
        z.object({
          label: short(40),
          value: short(40),
          delta: short(40).optional(),
          tone: jarvisToneSchema.optional(),
        }),
      )
      .min(1)
      .max(6),
  }),
  z.object({
    type: z.literal("list"),
    items: z
      .array(
        z.object({
          title: short(200),
          subtitle: short(300).optional(),
          trailing: short(60).optional(),
          symbol: symbol.optional(),
          tone: jarvisToneSchema.optional(),
          action: jarvisViewActionSchema.optional(),
        }),
      )
      .max(60),
  }),
  z.object({
    type: z.literal("table"),
    columns: z.array(short(40)).min(1).max(6),
    rows: z.array(z.array(short(120)).max(6)).max(60),
    /** Per column; numbers read better right-aligned. */
    align: z
      .array(z.enum(["left", "right"]))
      .max(6)
      .optional(),
  }),
  z.object({
    type: z.literal("chart"),
    kind: z.enum(["line", "bar", "area"]),
    unit: short(12).optional(),
    series: z
      .array(
        z.object({
          label: short(40),
          points: z
            .array(z.object({ x: short(40), y: z.number() }))
            .min(1)
            .max(120),
        }),
      )
      .min(1)
      .max(4),
  }),
  z.object({
    type: z.literal("progress"),
    items: z
      .array(
        z.object({
          label: short(60),
          value: z.number(),
          max: z.number().positive(),
          caption: short(60).optional(),
          tone: jarvisToneSchema.optional(),
        }),
      )
      .min(1)
      .max(12),
  }),
  z.object({
    type: z.literal("timeline"),
    items: z
      .array(
        z.object({
          time: short(40),
          title: short(200),
          subtitle: short(300).optional(),
          tone: jarvisToneSchema.optional(),
          action: jarvisViewActionSchema.optional(),
        }),
      )
      .max(40),
  }),
  z.object({
    type: z.literal("image"),
    url: z.url().max(2_000),
    caption: short(200).optional(),
    aspect: z.number().positive().max(4).optional(),
  }),
  z.object({
    type: z.literal("actions"),
    items: z
      .array(
        z.object({
          label: short(40),
          symbol: symbol.optional(),
          action: jarvisViewActionSchema,
        }),
      )
      .min(1)
      .max(4),
  }),
  z.object({ type: z.literal("divider") }),
]);
export type JarvisViewBlock = z.infer<typeof jarvisViewBlockSchema>;
export type JarvisViewBlockType = JarvisViewBlock["type"];

export const jarvisViewSchema = z.object({
  title: short(80),
  subtitle: short(160).optional(),
  /**
   * What this view answers, in his words ("my budget this month"). Pinning
   * stores it, and a refresh re-composes the view from it.
   */
  request: short(500),
  blocks: z.array(jarvisViewBlockSchema).min(1).max(40),
});
export type JarvisView = z.infer<typeof jarvisViewSchema>;

/** A view kept on the home screen, re-composed from its request on refresh. */
export const jarvisPinnedViewSchema = z.object({
  id: z.string(),
  request: z.string(),
  view: jarvisViewSchema,
  order: z.number().int(),
  composedAt: z.iso.datetime(),
});
export type JarvisPinnedView = z.infer<typeof jarvisPinnedViewSchema>;

export const jarvisPinViewRequestSchema = z.object({
  view: jarvisViewSchema,
});
export type JarvisPinViewRequest = z.infer<typeof jarvisPinViewRequestSchema>;

export const jarvisReorderViewsRequestSchema = z.object({
  ids: z.array(z.string().min(1)).max(50),
});
export type JarvisReorderViewsRequest = z.infer<
  typeof jarvisReorderViewsRequestSchema
>;
