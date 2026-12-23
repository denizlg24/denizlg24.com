import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { KeyDanger, KeySettings } from "@/components/key-parts";
import { signedIn } from "@/lib/auth";
import { apiUrl } from "@/lib/env";
import { loadKey, loadKeys, loadKeyTags } from "@/lib/keys";
import { loadModels } from "@/lib/models";
import { loadTotals } from "@/lib/stats";

export const metadata: Metadata = { title: "Key settings" };

export default async function KeySettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!(await signedIn())) return null;
  const { id } = await params;
  const [key, keys, models, tags] = await Promise.all([
    loadKey(id),
    loadKeys(),
    loadModels(),
    loadKeyTags(),
  ]);
  if (!key) notFound();
  const { requests } = await loadTotals({ keyId: key.id }, 0, Date.now());
  return (
    <div className="flex max-w-3xl flex-col gap-10">
      <KeySettings
        apiKey={key}
        models={models.map((model) => model.id)}
        tags={tags}
        names={keys
          .filter((other) => other.id !== key.id)
          .map((other) => other.name)}
      />
      <KeyDanger
        apiKey={key}
        base={apiUrl()}
        model={
          key.models[0] ?? models.find((model) => model.enabled)?.id ?? "model"
        }
        requests={requests}
      />
    </div>
  );
}
