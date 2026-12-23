import {
  ConsolePage,
  ConsoleTabs,
  ConsoleTitle,
  MetaDot,
} from "@repo/console/page";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ModelActions } from "@/components/model-parts";
import { PageRefresh } from "@/components/page-refresh";
import { Dot } from "@/components/status";
import { signedIn } from "@/lib/auth";
import { loadGatewayState } from "@/lib/gateway";
import { loadModel } from "@/lib/models";

export default async function ModelLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  if (!(await signedIn())) return null;
  const [model, state] = await Promise.all([
    params.then(({ id }) => loadModel(decodeURIComponent(id))),
    loadGatewayState(),
  ]);
  if (!model) notFound();
  const engine = state?.models.find((entry) => entry.id === model.id);
  const base = `/models/${encodeURIComponent(model.id)}`;
  return (
    <ConsolePage className="gap-8">
      <PageRefresh every={15_000} />
      <ConsoleTitle
        crumbs={[{ href: "/models", label: "Models" }]}
        title={model.id}
        meta={
          <>
            <span className="inline-flex items-center gap-1.5">
              <Dot
                fill={
                  !model.enabled || !engine
                    ? "bg-muted-foreground/40"
                    : engine.healthy
                      ? "bg-status-good"
                      : "bg-status-critical"
                }
              />
              {!model.enabled
                ? "Disabled"
                : engine
                  ? engine.healthy
                    ? "Healthy"
                    : "Down"
                  : "Unknown"}
            </span>
            <MetaDot />
            <span>r{model.revision}</span>
            {engine?.build ? (
              <>
                <MetaDot />
                <span>{engine.build}</span>
              </>
            ) : null}
            {engine && engine.running + engine.queued > 0 ? (
              <>
                <MetaDot />
                <span>
                  {engine.running} running, {engine.queued} queued
                </span>
              </>
            ) : null}
            {model.aliases.length > 0 ? (
              <>
                <MetaDot />
                <span className="truncate">{model.aliases.join(", ")}</span>
              </>
            ) : null}
          </>
        }
        actions={<ModelActions id={model.id} enabled={model.enabled} />}
      >
        {engine?.error && model.enabled ? (
          <p
            role="alert"
            className="border-l-2 border-status-critical pl-3 text-[13px] text-accent-strong"
          >
            {engine.error}
          </p>
        ) : null}
      </ConsoleTitle>
      <ConsoleTabs
        tabs={[
          { href: base, label: "Performance", exact: true },
          { href: `${base}/config`, label: "Config" },
          { href: `${base}/revisions`, label: "Revisions" },
        ]}
      />
      {children}
    </ConsolePage>
  );
}
