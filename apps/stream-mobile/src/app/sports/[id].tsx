import { useLocalSearchParams } from "expo-router";
import { SportsWatchScreen } from "@/features/sports/watch-screen";

export default function Watch() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <SportsWatchScreen key={id} id={id} />;
}
