import { Stack } from "expo-router";

/** Every tab opens the same details, so going back returns to where one was. */
export const unstable_settings = {
  initialRouteName: "index",
  spending: { initialRouteName: "spending" },
  budgets: { initialRouteName: "budgets/index" },
  accounts: { initialRouteName: "accounts/index" },
  family: { initialRouteName: "family" },
};

export default function TabStack() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
