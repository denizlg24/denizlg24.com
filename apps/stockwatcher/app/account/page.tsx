import { ArrowRight, ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AccessTokens } from "@/components/account/access-tokens";
import { ProfilePicture } from "@/components/account/profile-picture";
import { appOrigin, authAccountUrl, authAppUrl, currentUser } from "@/lib/auth";
import { balance, billingEnabled } from "@/lib/billing/credits";
import { sessionInput } from "@/lib/billing/stripe-core";
import { listTokens } from "@/lib/mcp/tokens";
import { pictureUrl } from "@/lib/profile-picture";

const creditFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

function AuthLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="account-auth-link">
      {children}
      <ArrowUpRight aria-hidden size={13} />
    </a>
  );
}

export default async function AccountPage({
  searchParams,
}: PageProps<"/account">) {
  const user = await currentUser();
  if (!user) redirect("/");
  // Checkout used to return here; a payment method that left the page and
  // comes back on an old return URL finishes on Purchases.
  const { checkout } = await searchParams;
  const returned = sessionInput.safeParse({ id: checkout });
  if (returned.success)
    redirect(`/purchases?checkout=${encodeURIComponent(returned.data.id)}`);
  const metered = billingEnabled() && !user.demo;
  const tokensAvailable = !user.demo && Boolean(process.env.DATABASE_URL);
  const [credits, tokens, picture] = await Promise.all([
    metered ? balance(user.id).catch(() => null) : Promise.resolve(null),
    tokensAvailable ? listTokens(user.id).catch(() => []) : Promise.resolve([]),
    user.demo ? Promise.resolve(null) : pictureUrl(user.id),
  ]);
  const authHost = new URL(authAppUrl()).host;
  const sections = [
    { id: "profile", label: "Profile" },
    ...(user.demo ? [] : [{ id: "security", label: "Security" }]),
    { id: "credits", label: "Credits" },
    ...(tokensAvailable ? [{ id: "mcp", label: "MCP access" }] : []),
  ];

  return (
    <>
      <header className="view-header">
        <h1>Account</h1>
      </header>
      <nav className="account-index" aria-label="Account sections">
        {sections.map((section) => (
          <a key={section.id} href={`#${section.id}`}>
            {section.label}
          </a>
        ))}
      </nav>

      <section className="section" id="profile" aria-labelledby="profile-title">
        <header className="section-head">
          <div>
            <h2 id="profile-title">Profile</h2>
            <p>
              {user.demo
                ? "Preview workspaces have no account behind them."
                : "Your name and email come from the deniz auth account you sign in with."}
            </p>
          </div>
        </header>
        <div className="account-profile">
          {user.demo ? null : (
            <ProfilePicture name={user.name} initial={picture} />
          )}
          <dl className="account-rows">
            <div>
              <dt>Name</dt>
              <dd>
                <span className="account-value">{user.name}</span>
                {user.demo ? null : (
                  <span className="account-hint">
                    <AuthLink href={authAccountUrl("account")}>
                      Change on deniz auth
                    </AuthLink>
                    <span>Updates here the next time you sign in.</span>
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>
                <span className="account-value">
                  {user.demo
                    ? "Preview workspace"
                    : (user.email ?? "Not shared")}
                </span>
                {user.demo || !user.email ? null : (
                  <span className="account-hint">
                    {user.emailVerified ? "Verified" : "Not verified yet"}
                  </span>
                )}
              </dd>
            </div>
          </dl>
        </div>
      </section>

      {user.demo ? null : (
        <section
          className="section"
          id="security"
          aria-labelledby="security-title"
        >
          <header className="section-head">
            <div>
              <h2 id="security-title">Security</h2>
              <p>
                {`Stockwatcher signs you in with deniz auth, so your password and two-step sign-in are changed there, at ${authHost}. A link there brings you back.`}
              </p>
            </div>
          </header>
          <dl className="account-rows">
            <div>
              <dt>Password</dt>
              <dd>
                <span className="account-value account-note">
                  Needs your current password
                </span>
                <span className="account-hint">
                  <AuthLink href={authAccountUrl("security", "password")}>
                    Change password
                  </AuthLink>
                </span>
              </dd>
            </div>
            <div>
              <dt>Two-factor</dt>
              <dd>
                <span className="account-value account-note">
                  A code from an authenticator app after your password
                </span>
                <span className="account-hint">
                  <AuthLink href={authAccountUrl("security", "two-factor")}>
                    Set up or turn off
                  </AuthLink>
                </span>
              </dd>
            </div>
            <div>
              <dt>Devices</dt>
              <dd>
                <span className="account-value account-note">
                  Passkeys, trusted devices and where you're signed in
                </span>
                <span className="account-hint">
                  <AuthLink href={authAccountUrl("security", "passkeys")}>
                    Review
                  </AuthLink>
                </span>
              </dd>
            </div>
          </dl>
        </section>
      )}

      <section className="section" id="credits" aria-labelledby="credits-title">
        <header className="section-head">
          <div>
            <h2 id="credits-title">Credits</h2>
            {metered ? (
              <p>
                Buying credits, invoices, refunds, cards and billing details
                live in Purchases.
              </p>
            ) : null}
          </div>
        </header>
        {metered ? (
          <dl className="account-rows">
            <div>
              <dt>Balance</dt>
              <dd>
                <span className="account-value">
                  {credits
                    ? `${creditFormat.format(credits.available)} credits available`
                    : "Could not be loaded"}
                </span>
                <span className="account-hint">
                  <Link href="/purchases" className="account-auth-link">
                    Purchases
                    <ArrowRight aria-hidden size={13} />
                  </Link>
                </span>
              </dd>
            </div>
          </dl>
        ) : (
          <p className="empty">
            <strong>Credits are off.</strong>{" "}
            {user.demo
              ? "Preview workspaces do not use credits."
              : "The assistant is not metered on this installation."}
          </p>
        )}
      </section>

      {tokensAvailable ? (
        <section className="section" id="mcp" aria-labelledby="mcp-title">
          <header className="section-head">
            <div>
              <h2 id="mcp-title">MCP access</h2>
              <p>
                Tokens for your own agents at <code>{appOrigin()}/mcp</code>.
                Data tools are free; revoke a token to cut it off.
              </p>
            </div>
          </header>
          <AccessTokens tokens={tokens} endpoint={`${appOrigin()}/mcp`} />
        </section>
      ) : null}
    </>
  );
}
