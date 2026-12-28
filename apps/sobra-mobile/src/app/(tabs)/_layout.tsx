import { Tabs } from "expo-router/js-tabs";
import { TabBar } from "@/features/shell/tab-bar";

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{ headerShown: false }}
      tabBar={(props) => <TabBar {...props} />}
    >
      <Tabs.Screen name="(overview)" options={{ title: "Overview" }} />
      <Tabs.Screen name="(spending)" options={{ title: "Spending" }} />
      <Tabs.Screen name="(budgets)" options={{ title: "Budgets" }} />
      <Tabs.Screen name="(accounts)" options={{ title: "Accounts" }} />
      <Tabs.Screen name="(family)" options={{ title: "Family" }} />
    </Tabs>
  );
}
