import type { Metadata } from "next";

export const SITE_URL = "https://aznik.denizlg24.com";
export const SITE_TITLE = "Aznik | Rewritable AI inference chips";
export const SITE_DESCRIPTION =
  "Aznik designs AI accelerators that hold a whole language model in on-chip memory. RW1 targets 17,000 tokens per second for a single user, and new weights turn it into a different model.";

export function pageMetadata({
  title,
  description,
  path,
  image = "/opengraph-image.jpg",
}: {
  title: string;
  description: string;
  path: string;
  image?: string;
}): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: "Aznik",
      locale: "en_US",
      title: `${title} | Aznik`,
      description,
      url: path,
      images: { url: image, width: 1200, height: 630 },
    },
    twitter: {
      card: "summary_large_image",
      title: `${title} | Aznik`,
      description,
      images: image,
    },
  };
}
