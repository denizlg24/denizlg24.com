import { useLocalSearchParams } from "expo-router";
import { TvSportsWatchScreen } from "@/features/tv/player/tv-sports-watch-screen";

export default function Watch() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <TvSportsWatchScreen key={id} id={id} />;
}
