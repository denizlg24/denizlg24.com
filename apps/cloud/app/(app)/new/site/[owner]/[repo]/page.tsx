import type { Metadata } from "next";
import { Suspense } from "react";
import { ConfigureImport } from "@/components/import/configure";

type Props = PageProps<"/new/site/[owner]/[repo]">;

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { repo } = await props.params;
  return { title: `import ${decodeURIComponent(repo)}` };
}

export default async function ConfigurePage(props: Props) {
  const { owner, repo } = await props.params;
  return (
    <Suspense>
      <ConfigureImport
        owner={decodeURIComponent(owner)}
        repo={decodeURIComponent(repo)}
      />
    </Suspense>
  );
}
