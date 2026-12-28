import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";

type Held = readonly [key: readonly string[], data: object];

/** Hands what a page read on the server to the queries its client side runs. */
export function Hydrate({
  data,
  children,
}: {
  data: readonly Held[];
  children: React.ReactNode;
}) {
  const client = new QueryClient();
  for (const [key, value] of data) client.setQueryData(key, value);
  return (
    <HydrationBoundary state={dehydrate(client)}>{children}</HydrationBoundary>
  );
}
