export const revalidate = 604800; // Revalidate every 30 days

import type { Metadata } from "next";
import { LookGate } from "@/components/look/look-controls";
import { loadGameData } from "@/components/looks/game/game-data";
import { VillageGame } from "@/components/looks/game/village-game";
import { SimpleHome } from "@/components/simple/simple-home";
import { getCvUrl } from "@/lib/cv";

export const metadata: Metadata = {
  title: {
    absolute: "Home | Deniz Lopes Güneş",
  },
  description:
    "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
  openGraph: {
    title: "Home | Deniz Lopes Güneş",
    description:
      "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
    url: "https://denizlg24.com",
    type: "website",
    locale: "en_US",
    siteName: "Deniz Lopes Güneş Portfolio",
  },
  twitter: {
    card: "summary_large_image",
    title: "Home | Deniz Lopes Güneş",
    description:
      "Hi, I'm Deniz, an AI Engineer at Pandora in Copenhagen and MSc student at DTU specialising in chip design and hardware/software co-design.",
  },
};

export default async function Home() {
  const cvUrl = await getCvUrl();
  const gameData = await loadGameData(cvUrl);

  return (
    <>
      <main className="-mt-26 look-simple:hidden">
        <div className="h-[100svh] min-h-[32rem] w-full bg-[#0b1210]">
          <LookGate look="pixel">
            <VillageGame data={gameData} />
          </LookGate>
        </div>
      </main>
      <div className="hidden look-simple:block">
        <SimpleHome cvUrl={cvUrl} />
      </div>
    </>
  );
}
