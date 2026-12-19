import { colors } from "@repo/native-ui";
import type { JarvisTone } from "@repo/schemas";
import type { ColorValue } from "react-native";

/** For marks: dots, bars, symbols, progress fills. */
export function toneMark(tone: JarvisTone | undefined): ColorValue {
  switch (tone) {
    case "positive":
      return colors.working;
    case "negative":
      return colors.destructive;
    case "warning":
      return colors.onBreak;
    case "accent":
      return colors.accent;
    default:
      return colors.secondaryLabel;
  }
}

/** For text: sage reads too light on the light background, so accent text takes the tint. */
export function toneText(tone: JarvisTone | undefined): ColorValue {
  switch (tone) {
    case "positive":
      return colors.working;
    case "negative":
      return colors.destructive;
    case "warning":
      return colors.onBreak;
    case "accent":
      return colors.tint;
    default:
      return colors.label;
  }
}
