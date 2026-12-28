import {
  type TextProps as NativeProps,
  Text as NativeText,
} from "react-native";
import {
  fonts,
  sizes,
  type TextSize,
  type Tone,
  useColors,
  type Weight,
} from "./theme";

export interface TextProps extends NativeProps {
  size?: TextSize;
  weight?: Weight;
  tone?: Tone;
  /** Equal-width figures, for amounts that sit in a column. */
  column?: boolean;
}

export function Text({
  size = "body",
  weight,
  tone = "ink",
  column,
  style,
  children,
  ...props
}: TextProps) {
  const colors = useColors();
  const preset = sizes[size];
  return (
    <NativeText
      maxFontSizeMultiplier={preset.grows}
      {...props}
      style={[
        preset.style,
        {
          color: colors[tone],
          fontFamily: fonts[weight ?? preset.weight],
          includeFontPadding: false,
        },
        column ? { fontVariant: ["tabular-nums"] } : null,
        style,
      ]}
    >
      {column && typeof children === "string"
        ? children
            .split(/([.,:])/)
            .map((part, index) =>
              index % 2 === 1 ? <Mark key={index}>{part}</Mark> : part,
            )
        : children}
    </NativeText>
  );
}

/** The font's tabular figures also widen a point, comma or colon to a digit. */
function Mark({ children }: { children: string }) {
  return (
    <NativeText style={{ fontVariant: ["proportional-nums"] }}>
      {children}
    </NativeText>
  );
}
