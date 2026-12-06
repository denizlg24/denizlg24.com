import { GroupHeader } from "./group-header";

export default async function GroupLayout({
  params,
  children,
}: LayoutProps<"/g/[group]">) {
  const { group } = await params;
  return (
    <>
      <div className="mx-auto w-full max-w-7xl px-4 pt-3 md:px-8">
        <GroupHeader group={group} />
      </div>
      {children}
    </>
  );
}
