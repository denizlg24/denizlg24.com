import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Authenticator Extension Privacy Policy",
  description:
    "What the denizlg24 Authenticator browser extension stores, where it sends data, and what it never collects.",
  path: "/extension-privacy",
});

export default function Page() {
  return (
    <div className="page">
      <header>
        <h1>Authenticator extension privacy</h1>
      </header>
      <div className="section">
        <h2>August 2026</h2>
        <div className="article">
          <h2>What it is</h2>
          <p>
            The denizlg24 Authenticator is a browser extension that generates
            time-based one-time passwords (TOTP) from secrets held in the
            authenticator section of denizlg24.com. It is a single-user tool: it
            only ever talks to the server you configure with your own API key.
          </p>

          <h2>What it stores</h2>
          <p>
            Everything the extension keeps lives on your own device, in the
            browser&apos;s extension storage. Nothing is stored anywhere else,
            and there is no account, no analytics and no telemetry.
          </p>
          <ul>
            <li>
              <strong>TOTP secrets, account labels and your API key</strong> —
              encrypted with AES-256-GCM under a key derived from your
              passphrase (PBKDF2-SHA256, 600,000 iterations). The passphrase is
              never stored; without it the stored data cannot be read, including
              by the author.
            </li>
            <li>
              <strong>
                The server address, timing preferences and the time of the last
                sync
              </strong>{" "}
              — stored unencrypted, because none of it is sensitive.
            </li>
            <li>
              <strong>The unlocked encryption key</strong> — held in memory only
              (<code>storage.session</code>) while the vault is unlocked, and
              discarded when the browser closes or the auto-lock timer fires.
            </li>
          </ul>

          <h2>What it sends</h2>
          <p>
            The extension makes network requests to exactly one place: the API
            base URL you enter during setup, which defaults to denizlg24.com.
            Those requests carry your API key and the authenticator accounts
            being synchronised. No data is sent to any third party, no data is
            sold or transferred for advertising, and no code is loaded from a
            remote source.
          </p>

          <h2>Permissions</h2>
          <ul>
            <li>
              <strong>storage</strong> — to keep the encrypted vault and
              settings on your device.
            </li>
            <li>
              <strong>alarms</strong> — to run the periodic sync and the idle
              auto-lock.
            </li>
            <li>
              <strong>clipboardWrite</strong> — to copy a code when you click
              it.
            </li>
            <li>
              <strong>access to denizlg24.com</strong> — to reach the
              authenticator API. Any other address you configure is requested at
              that moment and can be declined.
            </li>
          </ul>

          <h2>Removing your data</h2>
          <p>
            Uninstalling the extension deletes its storage. The options page
            also has an erase action that clears the vault and all settings
            immediately.
          </p>

          <h2>Contact</h2>
          <p>Questions about this policy: denizlg24@gmail.com.</p>
        </div>
      </div>
    </div>
  );
}
