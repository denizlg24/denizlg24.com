import type { Metadata } from "next";
import { SITE_URL } from "./profile";

export function pageMetadata({
  title,
  description,
  path,
  type = "website",
}: {
  title: string;
  description: string;
  path: string;
  type?: "website" | "article";
}): Metadata {
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: `${title} | Deniz Lopes Güneş`,
      description,
      url: `${SITE_URL}${path}`,
      type,
      locale: "en_US",
      siteName: "Deniz Lopes Güneş",
    },
    twitter: { card: "summary_large_image", title, description },
  };
}
