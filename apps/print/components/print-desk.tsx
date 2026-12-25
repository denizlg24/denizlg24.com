"use client";

import { ACCEPTED } from "@repo/utils/printable";
import { FolderOpen, Upload } from "lucide-react";
import Link from "next/link";
import { type DragEvent, useEffect, useRef, useState } from "react";
import type { Overview, PrintDocument } from "@/lib/contract";
import {
  DriveError,
  driveSignInUrl,
  driveFile as fetchDriveFile,
} from "@/lib/drive";
import { UploadError, uploadDocument } from "@/lib/upload";
import { DrivePicker } from "./drive-picker";
import { PrintSettings } from "./print-settings";
import { History, Queue } from "./queue";
import { Button, buttonClass, Notice, PrinterDrawing } from "./ui";
import { useOverview } from "./use-overview";

type Source = {
  name: string;
  read: () => Promise<{ name: string; body: Blob }>;
};

const messageOf = (error: unknown) =>
  error instanceof UploadError || error instanceof DriveError
    ? error.message
    : "Something went wrong. Try again.";

export function PrintDesk({
  initial,
  driveFile,
}: {
  initial: Overview;
  driveFile: string | null;
}) {
  const { overview, refresh } = useOverview(initial);
  const [documents, setDocuments] = useState<PrintDocument[]>([]);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [signInFor, setSignInFor] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const opened = useRef<string | null>(null);

  async function prepare(sources: readonly Source[]) {
    setErrors([]);
    setSignInFor(null);
    setSent(null);
    for (const [index, source] of sources.entries()) {
      setPreparing(
        sources.length > 1
          ? `${source.name} (${index + 1} of ${sources.length})`
          : source.name,
      );
      try {
        const { name, body } = await source.read();
        const document = await uploadDocument(name, body);
        setDocuments((now) => [...now, document]);
      } catch (error) {
        setErrors((now) => [...now, messageOf(error)]);
      }
    }
    setPreparing(null);
  }

  const fromDrive = (id: string, name: string) =>
    prepare([
      {
        name,
        read: () =>
          fetchDriveFile(id).catch((error: unknown) => {
            if (error instanceof DriveError && error.signedOut) {
              setSignInFor(id);
            }
            throw error;
          }),
      },
    ]);

  const fromDevice = (files: Iterable<File>) =>
    prepare(
      Array.from(files, (file) => ({
        name: file.name,
        read: async () => ({ name: file.name, body: file }),
      })),
    );

  useEffect(() => {
    if (!driveFile || opened.current === driveFile) return;
    opened.current = driveFile;
    // A reload must not fetch it again.
    history.replaceState(null, "", "/");
    void fromDrive(driveFile, "your file");
  }, [driveFile]);

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    if (!preparing && event.dataTransfer.files.length > 0) {
      void fromDevice(event.dataTransfer.files);
    }
  }

  if (overview.printers.length === 0) {
    return (
      <section className="mx-auto grid max-w-md justify-items-start gap-6 pt-6">
        <PrinterDrawing className="w-32" />
        <h1 className="text-4xl leading-tight font-semibold tracking-tight">
          Let’s set up a printer first
        </h1>
        <p className="text-lg text-muted">
          Switch the printer on and make sure it is on the home Wi‑Fi. We’ll
          look for it from here.
        </p>
        <Link href="/printers" className={buttonClass("primary")}>
          Set up a printer
        </Link>
      </section>
    );
  }

  const choosing = documents.length === 0;
  return (
    <div className="grid gap-16">
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPTED}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length > 0) void fromDevice(files);
        }}
      />
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setOver(false);
        }}
        onDrop={drop}
        className="grid gap-6"
      >
        {sent ? (
          <p role="status" className="text-lg font-medium">
            {sent}
          </p>
        ) : null}
        {errors.map((error) => (
          <Notice key={error}>{error}</Notice>
        ))}
        {signInFor ? (
          <a
            href={driveSignInUrl(signInFor)}
            className={`${buttonClass("primary")} justify-self-start`}
          >
            Sign in to the drive
          </a>
        ) : null}
        {preparing ? (
          <div
            role="status"
            className="grid min-h-72 place-content-center justify-items-center gap-5 rounded-3xl bg-wash px-6 py-12 text-center"
          >
            <PrinterDrawing feeding className="w-28" />
            <p className="max-w-full text-lg break-words">
              Getting {preparing} ready…
            </p>
          </div>
        ) : choosing ? (
          <section
            className={`grid min-h-80 place-content-center justify-items-center gap-7 rounded-3xl px-6 py-14 text-center transition ${over ? "bg-line" : "bg-wash"}`}
          >
            <div className="grid gap-3">
              <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
                What would you like to print?
              </h1>
              <p className="text-lg text-muted">
                PDFs, pictures and Office documents
                <span className="hidden sm:inline">, or drop them here</span>
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <Button kind="primary" onClick={() => input.current?.click()}>
                <Upload className="size-5" />
                From this device
              </Button>
              <Button onClick={() => setBrowsing(true)}>
                <FolderOpen className="size-5" />
                From the family drive
              </Button>
            </div>
          </section>
        ) : (
          <PrintSettings
            documents={documents}
            printers={overview.printers}
            onRemove={(id) =>
              setDocuments((now) => now.filter((entry) => entry.id !== id))
            }
            onAddFromDevice={() => input.current?.click()}
            onAddFromDrive={() => setBrowsing(true)}
            onClear={() => setDocuments([])}
            onSent={(message) => {
              setDocuments([]);
              setErrors([]);
              setSent(message);
              void refresh();
            }}
          />
        )}
      </div>
      <Queue overview={overview} onChange={refresh} />
      <History
        overview={overview}
        onPrintAgain={(document) => {
          setErrors([]);
          setSent(null);
          setDocuments([document]);
          scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      {browsing ? (
        <DrivePicker
          onClose={() => setBrowsing(false)}
          onPick={({ id, name }) => {
            setBrowsing(false);
            void fromDrive(id, name);
          }}
        />
      ) : null}
    </div>
  );
}
