"use client";

import type { SmbPlatform } from "@repo/schemas/cloud";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@repo/ui/accordion";
import type { ReactNode } from "react";
import { Steps, Ui } from "./guide";

interface HelpTopic {
  id: string;
  title: string;
  /** Left out when it can happen on any device. */
  platform?: SmbPlatform;
  body: ReactNode;
}

function troubleshooting(host: string): HelpTopic[] {
  return [
    {
      body: (
        <>
          <p>
            The drives only work on the family's private network. Deniz sets
            that up on each device, so if yours can't find the server, ask him
            to check it.
          </p>
          <p>
            Before you do, make sure the device is online and that you copied
            the whole address. The old address doesn't work any more.
          </p>
        </>
      ),
      id: "not-found",
      title: "It can't find or reach the server",
    },
    {
      body: (
        <>
          <p>
            Use the sign-in name and password you got when you added this
            device. They aren't the username and password you use on this
            website.
          </p>
          <p>
            Copy them with the buttons if you can, and choose Registered User
            rather than Guest if you're asked. If you no longer have the
            password, remove the device from the list and add it again to get a
            new one.
          </p>
        </>
      ),
      id: "password",
      title: "It says the name or password is wrong",
    },
    {
      body: (
        <>
          <p>
            Windows allows one sign-in at a time for both drives, and it's still
            holding on to another one. It may say that multiple connections are
            not allowed, or that the folder is mapped with a different user name
            and password.
          </p>
          <Steps>
            <li>
              In File Explorer, open <Ui>This PC</Ui>. Right-click each Deniz
              Cloud drive and choose <Ui>Disconnect</Ui>. You may have to select{" "}
              <Ui>Show more options</Ui> first.
            </li>
            <li>
              Search for <Ui>Credential Manager</Ui> in the Start menu, open it
              and select <Ui>Windows Credentials</Ui>. Remove the entry for{" "}
              <span className="break-all font-mono text-[13px]">{host}</span> if
              there is one.
            </li>
            <li>
              Restart the computer, then connect both drives again with the same
              sign-in name and password.
            </li>
          </Steps>
        </>
      ),
      id: "windows-second",
      platform: "windows",
      title: "Windows won't accept a second sign-in",
    },
    {
      body: (
        <>
          <p>
            In Files, tap <Ui>Browse</Ui> until you see the full list, and look
            under <Ui>Shared</Ui>. Large folders can take a moment to fill in.
          </p>
          <p>
            Still empty? Tap the eject button next to the server, then connect
            to it again. If it stays empty or keeps loading, ask Deniz to check
            that the phone is on the family's private network.
          </p>
        </>
      ),
      id: "ios-empty",
      platform: "ios",
      title: "My iPhone or iPad connects but shows nothing",
    },
  ];
}

function Topics({ topics }: { topics: HelpTopic[] }) {
  return (
    <Accordion type="multiple" className="-mt-2">
      {topics.map((topic) => (
        <AccordionItem key={topic.id} value={topic.id}>
          <AccordionTrigger className="py-3">{topic.title}</AccordionTrigger>
          <AccordionContent className="flex max-w-prose flex-col gap-3 leading-relaxed">
            {topic.body}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

/** With a platform, only what can go wrong on that kind of device. */
export function Troubleshooting({
  host,
  platform,
}: {
  host: string;
  platform?: SmbPlatform;
}) {
  return (
    <Topics
      topics={troubleshooting(host).filter(
        (topic) => !platform || !topic.platform || topic.platform === platform,
      )}
    />
  );
}

const OLD_DRIVES: HelpTopic[] = [
  {
    body: (
      <Steps>
        <li>
          In Finder, click the eject button next to the old drive in the
          sidebar. If it's no longer there, go to the next step.
        </li>
        <li>
          Open <Ui>System Settings</Ui>, then <Ui>General</Ui>, then{" "}
          <Ui>Login Items & Extensions</Ui>. Select the old drive under{" "}
          <Ui>Open at Login</Ui> and click <Ui>−</Ui>.
        </li>
      </Steps>
    ),
    id: "mac",
    title: "Remove the old drive from a Mac",
  },
  {
    body: (
      <Steps>
        <li>
          In File Explorer, open <Ui>This PC</Ui>.
        </li>
        <li>
          Right-click the old drive and choose <Ui>Disconnect</Ui>. You may have
          to select <Ui>Show more options</Ui> first.
        </li>
      </Steps>
    ),
    id: "windows",
    title: "Remove the old drive from a Windows computer",
  },
  {
    body: (
      <p>
        In the Files app, tap <Ui>Browse</Ui>, find the old server under{" "}
        <Ui>Shared</Ui> and tap the eject button next to it.
      </p>
    ),
    id: "ios",
    title: "Remove the old drive from an iPhone or iPad",
  },
];

export function OldDrives() {
  return (
    <>
      <p className="max-w-prose text-sm leading-relaxed">
        The drives have moved and the old address no longer works. Remove the
        old drive from your device, then add the device here. Your files are all
        still here.
      </p>
      <Topics topics={OLD_DRIVES} />
    </>
  );
}
