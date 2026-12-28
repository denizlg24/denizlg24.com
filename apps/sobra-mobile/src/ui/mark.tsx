import Svg, { Path, Rect } from "react-native-svg";
import { useColors } from "./theme";

/** The app's mark, drawn as in `scripts/render-icons.ts`. */
export function Mark({ width = 76 }: { width?: number }) {
  const colors = useColors();
  return (
    <Svg width={width} height={(width * 216) / 304} viewBox="104 148 304 216">
      <Path
        d="M120 204 H304 V308 H120 A16 16 0 0 1 104 292 V220 A16 16 0 0 1 120 204 Z"
        fill={colors.primary}
      />
      <Path
        d="M336 204 H392 A16 16 0 0 1 408 220 V292 A16 16 0 0 1 392 308 H336 Z"
        fill={colors.track}
      />
      <Rect x="308" y="148" width="24" height="216" rx="6" fill={colors.ink} />
    </Svg>
  );
}
