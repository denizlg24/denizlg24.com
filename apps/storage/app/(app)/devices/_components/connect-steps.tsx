"use client";

import type { SmbPlatform, SmbShare } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { ExternalLink } from "lucide-react";
import { Fragment } from "react";
import { CopyField, StepGroup, Steps, Ui } from "./guide";
import { DRIVE_LABELS, detectPlatform, signInUrl } from "./platform";

export interface DriveServer {
  host: string;
  shares: SmbShare[];
}

/** The addresses in the form this kind of device wants them typed. */
export function DriveAddresses({
  platform,
  server,
}: {
  platform: SmbPlatform;
  server: DriveServer;
}) {
  // Files lists every drive on a server after one sign-in, so an iPhone needs
  // the server alone rather than an address per drive.
  if (platform === "ios") {
    return <CopyField label="Address" value={`smb://${server.host}`} />;
  }
  return server.shares.map((share) => (
    <CopyField
      key={share.id}
      label={`Address for ${DRIVE_LABELS[share.id]}`}
      hint={`shows up as “${share.name}”`}
      value={platform === "windows" ? share.uncPath : share.smbUrl}
    />
  ));
}

export function ConnectSteps({
  platform,
  server,
  principal,
}: {
  platform: SmbPlatform;
  server: DriveServer;
  principal: string;
}) {
  switch (platform) {
    case "mac":
      return <MacSteps server={server} principal={principal} />;
    case "windows":
      return <WindowsSteps />;
    case "ios":
      return <IosSteps server={server} />;
    default:
      return <OtherSteps />;
  }
}

function MacSteps({
  server,
  principal,
}: {
  server: DriveServer;
  principal: string;
}) {
  return (
    <>
      <StepGroup title="Connect the drives">
        {detectPlatform() === "mac" && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              {server.shares.map((share) => (
                <Button key={share.id} variant="outline" asChild>
                  <a href={signInUrl(share.smbUrl, principal)}>
                    <ExternalLink />
                    Open {DRIVE_LABELS[share.id]} in Finder
                  </a>
                </Button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              On this Mac, these buttons fill in the address for you. Allow your
              browser to open Finder, then carry on from step 3. If nothing
              happens, start at step 1.
            </p>
          </div>
        )}
        <Steps>
          <li>
            Open Finder. In the menu bar at the top of the screen, choose{" "}
            <Ui>Go</Ui>, then <Ui>Connect to Server</Ui>.
          </li>
          <li>
            Paste the address for My files and click <Ui>Connect</Ui>. If your
            Mac asks whether you're sure, click <Ui>Connect</Ui> again.
          </li>
          <li>
            Choose <Ui>Registered User</Ui>, then paste the sign-in name and the
            password. Tick <Ui>Remember this password in my keychain</Ui> and
            click <Ui>Connect</Ui>.
          </li>
          <li>
            Your files open in a Finder window. Do the same with the address for
            Family. You normally won't have to sign in a second time.
          </li>
        </Steps>
      </StepGroup>
      <StepGroup title="Have them there every time you log in">
        <Steps>
          <li>
            Open <Ui>System Settings</Ui>, then <Ui>General</Ui>, then{" "}
            <Ui>Login Items & Extensions</Ui>.
          </li>
          <li>
            Under <Ui>Open at Login</Ui>, click <Ui>+</Ui>. Pick the drive in
            the sidebar, under <Ui>Locations</Ui>, and add it. Do this once for
            each drive.
          </li>
        </Steps>
      </StepGroup>
    </>
  );
}

function WindowsSteps() {
  return (
    <StepGroup title="Connect the drives">
      <Steps>
        <li>
          Open <Ui>File Explorer</Ui> and select <Ui>This PC</Ui> on the left.
        </li>
        <li>
          Select the <Ui>⋯</Ui> button at the top, then{" "}
          <Ui>Map network drive</Ui>. If it isn't there, right-click{" "}
          <Ui>This PC</Ui> and look for it in that menu.
        </li>
        <li>
          Leave the drive letter as it is and paste the address for My files
          into <Ui>Folder</Ui>.
        </li>
        <li>
          Tick both <Ui>Reconnect at sign-in</Ui> and{" "}
          <Ui>Connect using different credentials</Ui>, then select{" "}
          <Ui>Finish</Ui>.
        </li>
        <li>
          Paste the sign-in name and the password. Tick{" "}
          <Ui>Remember my credentials</Ui> and select <Ui>OK</Ui>. If Windows
          has already filled in another name, select <Ui>More choices</Ui> and{" "}
          <Ui>Use a different account</Ui> first.
        </li>
        <li>
          Do it all once more with the address for Family. Use the same sign-in
          name and password: Windows only accepts one sign-in for both drives.
        </li>
      </Steps>
      <p className="text-sm text-muted-foreground">
        Both drives are then under This PC, and come back each time you sign in
        to Windows.
      </p>
    </StepGroup>
  );
}

function IosSteps({ server }: { server: DriveServer }) {
  return (
    <StepGroup title="Connect the drives">
      <Steps>
        <li>
          Open the <Ui>Files</Ui> app and tap <Ui>Browse</Ui>. On an iPad, open
          the sidebar.
        </li>
        <li>
          Tap <Ui>⋯</Ui> at the top, then <Ui>Connect to Server</Ui>.
        </li>
        <li>
          Paste the address and tap <Ui>Connect</Ui>.
        </li>
        <li>
          Choose <Ui>Registered User</Ui>, paste the sign-in name and the
          password, and tap <Ui>Next</Ui>.
        </li>
        <li>
          Open the drive you want:{" "}
          {server.shares.map((share, index) => (
            <Fragment key={share.id}>
              {index > 0 && ", "}
              <Ui>{share.name}</Ui> for {DRIVE_LABELS[share.id]}
            </Fragment>
          ))}
          .
        </li>
      </Steps>
      <p className="text-sm text-muted-foreground">
        Next time, open Files, tap Browse and look under Shared. If it isn't
        there, go back to Connect to Server and pick it from the recent ones.
      </p>
    </StepGroup>
  );
}

function OtherSteps() {
  return (
    <StepGroup title="Connect the drives">
      <Steps>
        <li>
          Open the app you use to look at files and find{" "}
          <Ui>Connect to Server</Ui>, <Ui>Add network location</Ui> or something
          similar. On Linux it's usually under <Ui>Network</Ui> or{" "}
          <Ui>Other Locations</Ui>.
        </li>
        <li>Paste the address for My files and connect.</li>
        <li>
          Choose to sign in as a registered user if it asks, and paste the
          sign-in name and the password. If there's a box for a domain or
          workgroup, leave it as it is.
        </li>
        <li>Do the same with the address for Family.</li>
      </Steps>
    </StepGroup>
  );
}
