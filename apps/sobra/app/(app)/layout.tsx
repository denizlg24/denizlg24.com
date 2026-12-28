import { Hydrate } from "@/components/hydrate";
import { Providers, Shell } from "@/components/shell";
import { listAccounts } from "@/lib/api/accounts";
import { me } from "@/lib/api/me";
import { keys } from "@/lib/client/keys";
import { pageMember } from "@/lib/session";

export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const member = await pageMember("/");
  const [self, accounts] = await Promise.all([
    me(member),
    listAccounts(member),
  ]);
  return (
    <Providers>
      <Hydrate
        data={[
          [keys.me, self],
          [keys.accounts, accounts],
        ]}
      >
        <Shell>{children}</Shell>
      </Hydrate>
    </Providers>
  );
}
