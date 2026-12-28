import {
  Platform,
  StyleSheet,
  type TextStyle,
  useColorScheme,
} from "react-native";

export interface Palette {
  ground: string;
  ink: string;
  muted: string;
  hairline: string;
  surface: string;
  /** "Now" in every chart, and the one action that matters. */
  primary: string;
  onPrimary: string;
  track: string;
  before: string;
  /** Over a budget, or waiting on the person. */
  over: string;
}

export type Tone = keyof Palette;

const light: Palette = {
  ground: "#ffffff",
  ink: "#171b19",
  muted: "#5b645f",
  hairline: "#d5dad7",
  surface: "#f1f4f2",
  primary: "#00785c",
  onPrimary: "#ffffff",
  track: "#dcebe5",
  before: "#98a39d",
  over: "#c23d0c",
};

const dark: Palette = {
  ground: "#121513",
  ink: "#f1f4f2",
  muted: "#a3ada7",
  hairline: "#363e3a",
  surface: "#1d2220",
  primary: "#2f9e80",
  onPrimary: "#121513",
  track: "#1b3a31",
  before: "#77827c",
  over: "#e5673a",
};

export const palettes = { light, dark };

export function useColors(): Palette {
  return useColorScheme() === "dark" ? dark : light;
}

const face = (android: string, ios: string) =>
  Platform.select({ android, default: ios });

/** Weight is always the family: Android draws `fontWeight` with a synthetic face. */
export const fonts = {
  regular: face("SchibstedGrotesk_400Regular", "SchibstedGrotesk-Regular"),
  medium: face("SchibstedGrotesk_500Medium", "SchibstedGrotesk-Medium"),
  semibold: face("SchibstedGrotesk_600SemiBold", "SchibstedGrotesk-SemiBold"),
  bold: face("SchibstedGrotesk_700Bold", "SchibstedGrotesk-Bold"),
  extrabold: face(
    "SchibstedGrotesk_800ExtraBold",
    "SchibstedGrotesk-ExtraBold",
  ),
} as const;

export type Weight = keyof typeof fonts;

interface Size {
  style: TextStyle;
  weight: Weight;
  /** How far Dynamic Type may take it before the layout gives. */
  grows: number;
}

const size = (
  fontSize: number,
  lineHeight: number,
  weight: Weight,
  grows: number,
  letterSpacing = 0,
): Size => ({ style: { fontSize, lineHeight, letterSpacing }, weight, grows });

export const sizes = {
  /** The one figure a screen is about. */
  hero: size(76, 80, "semibold", 1.15, -3.4),
  total: size(52, 58, "semibold", 1.2, -2),
  figure: size(25, 31, "semibold", 1.35, -0.75),
  title: size(22, 28, "bold", 1.5, -0.2),
  heading: size(18, 24, "bold", 1.6),
  lead: size(17, 24, "medium", 1.7),
  body: size(16, 22, "regular", 2),
  small: size(14, 19, "regular", 2),
  tiny: size(13, 17, "medium", 1.7),
} satisfies Record<string, Size>;

export type TextSize = keyof typeof sizes;

export const GUTTER = 20;
export const RADIUS = 6;
export const HAIRLINE = Math.max(StyleSheet.hairlineWidth, 0.5);
/** 48dp is Android's floor and clears Apple's 44pt. */
export const TARGET = 48;
