// The faces `src/ui/theme.ts` names. iOS addresses a face by its PostScript
// name, Android by its file name.
const files = [
  "400Regular/SchibstedGrotesk_400Regular.ttf",
  "500Medium/SchibstedGrotesk_500Medium.ttf",
  "600SemiBold/SchibstedGrotesk_600SemiBold.ttf",
  "700Bold/SchibstedGrotesk_700Bold.ttf",
  "800ExtraBold/SchibstedGrotesk_800ExtraBold.ttf",
];

module.exports = files.map((file) =>
  require.resolve(`@expo-google-fonts/schibsted-grotesk/${file}`),
);
