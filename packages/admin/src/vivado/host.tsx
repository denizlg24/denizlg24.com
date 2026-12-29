"use client";

import { Page, PageBody, PageHeader, PageTitle } from "@repo/ui/page";
import { FilterTabs } from "@repo/ui/toolbar";
import {
  type FrameProps,
  type VivadoHost,
  VivadoHostProvider,
} from "@repo/vivado-ui/host";
import { useRouter } from "next/navigation";
import { type ReactNode, useMemo } from "react";
import { type AdminContextValue, useAdmin } from "../provider";

function VivadoFrame({
  title,
  icon,
  crumbs,
  meta,
  actions,
  tabs,
  width = "wide",
  bleed = false,
  children,
}: FrameProps) {
  const { slots } = useAdmin();
  const router = useRouter();
  return (
    <Page>
      <PageHeader
        leading={slots?.sidebarTrigger}
        icon={icon}
        title={title}
        crumbs={crumbs?.map(({ label, href }) => ({
          label,
          onClick: () => router.push(href),
        }))}
      >
        {actions}
      </PageHeader>
      {tabs ? (
        <div
          data-slot="page-toolbar"
          className="flex min-h-10 shrink-0 items-center overflow-x-auto border-b px-3 [scrollbar-width:none]"
        >
          <FilterTabs
            value={tabs.value}
            onChange={tabs.onChange}
            options={tabs.items.map((item) => ({ ...item }))}
          />
        </div>
      ) : null}
      {bleed ? (
        <PageBody bleed className="flex flex-col">
          {children}
        </PageBody>
      ) : (
        <PageBody width={width}>
          {meta && crumbs ? (
            <PageTitle title={title} meta={meta} />
          ) : meta ? (
            <div className="-mb-3 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
              {meta}
            </div>
          ) : null}
          {children}
        </PageBody>
      )}
    </Page>
  );
}

function vivadoHost({
  client,
  platform,
  routes,
}: Pick<AdminContextValue, "client" | "platform" | "routes">): VivadoHost {
  const at = (path: string) => `vivado/${path}`;
  return {
    client: {
      get: (path, options) => client.get(at(path), options),
      post: (path, body, options) => client.post(at(path), body, options),
      put: (path, body, options) => client.put(at(path), body, options),
      patch: (path, body, options) => client.patch(at(path), body, options),
      del: (path, options) => client.del(at(path), options),
      raw: (path, options) => client.raw(at(path), options),
      uploadFile: (path, file, options) =>
        client.uploadFile(at(path), file, options),
    },
    routes: routes.vivado,
    Frame: VivadoFrame,
    copyText: platform.copyText,
    downloadFile: (filename, data) => platform.downloadFile(filename, data),
    openExternal: platform.openExternal,
  };
}

export function VivadoAdminHost({ children }: { children: ReactNode }) {
  const { client, platform, routes } = useAdmin();
  const host = useMemo(
    () => vivadoHost({ client, platform, routes }),
    [client, platform, routes],
  );
  return <VivadoHostProvider host={host}>{children}</VivadoHostProvider>;
}
