"use client";

import { printableKind } from "@repo/utils/printable";
import {
  ChevronRight,
  File as FileIcon,
  FileText,
  Folder,
  Image as ImageIcon,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DriveError,
  type DrivePlace,
  driveFolder,
  drivePlaces,
  driveSignInUrl,
  searchDrive,
} from "@/lib/drive";
import { Dialog } from "./dialog";
import { Button, buttonClass, inputClass, Notice } from "./ui";

export interface DriveChoice {
  id: string;
  name: string;
}

interface Listing {
  folders: DrivePlace[];
  files: DriveChoice[];
  /** The next page to ask for, if there is one. */
  next: number | null;
}

const SEARCH_DELAY_MS = 300;

function asDriveError(error: unknown): DriveError {
  return error instanceof DriveError
    ? error
    : new DriveError("The family drive had a problem. Try again soon.");
}

export function DrivePicker({
  onPick,
  onClose,
}: {
  onPick: (file: DriveChoice) => void;
  onClose: () => void;
}) {
  const [trail, setTrail] = useState<DrivePlace[]>([]);
  const [query, setQuery] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<DriveError | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const latest = useRef(0);

  const folder = trail.at(-1);
  const term = query.trim();

  const load = useCallback(async () => {
    const request = ++latest.current;
    setListing(null);
    setError(null);
    try {
      let result: Listing;
      if (term) {
        const hits = await searchDrive(term);
        result = { folders: [], files: hits, next: null };
      } else if (folder) {
        const { contents, more } = await driveFolder(folder.id, 1);
        result = {
          folders: contents.subfolders,
          files: contents.files.map(({ id, filename }) => ({
            id,
            name: filename,
          })),
          next: more ? 2 : null,
        };
      } else {
        result = { folders: await drivePlaces(), files: [], next: null };
      }
      if (request === latest.current) setListing(result);
    } catch (reason) {
      if (request === latest.current) setError(asDriveError(reason));
    }
  }, [folder, term]);

  useEffect(() => {
    const timer = setTimeout(load, term ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [load, term]);

  async function loadMore(place: DrivePlace, page: number) {
    const request = latest.current;
    setLoadingMore(true);
    try {
      const { contents, more } = await driveFolder(place.id, page);
      if (request !== latest.current) return;
      setListing(
        (now) =>
          now && {
            ...now,
            files: [
              ...now.files,
              ...contents.files.map(({ id, filename }) => ({
                id,
                name: filename,
              })),
            ],
            next: more ? page + 1 : null,
          },
      );
    } catch (reason) {
      if (request === latest.current) setError(asDriveError(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  const empty =
    listing && listing.folders.length === 0 && listing.files.length === 0;

  return (
    <Dialog title="Family drive" onClose={onClose}>
      <div className="grid gap-3 px-6 pb-4">
        <label className="relative block">
          <span className="sr-only">Search the drive</span>
          <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name"
            className={`${inputClass} pl-12`}
          />
        </label>
        {!term && trail.length > 0 ? (
          <nav
            aria-label="Folder"
            className="flex flex-wrap items-center gap-x-1 text-[15px]"
          >
            <Crumb onClick={() => setTrail([])}>Drive</Crumb>
            {trail.map((place, index) => (
              <span key={place.id} className="flex items-center gap-1">
                <ChevronRight className="size-4 text-muted" />
                {index === trail.length - 1 ? (
                  <span className="px-1 font-medium">{place.name}</span>
                ) : (
                  <Crumb onClick={() => setTrail(trail.slice(0, index + 1))}>
                    {place.name}
                  </Crumb>
                )}
              </span>
            ))}
          </nav>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {error ? (
          <div className="grid justify-items-start gap-5 pt-4">
            <Notice>{error.message}</Notice>
            {error.signedOut ? (
              <a href={driveSignInUrl()} className={buttonClass("primary")}>
                Sign in to the drive
              </a>
            ) : (
              <Button onClick={load}>Try again</Button>
            )}
          </div>
        ) : null}
        {!error && !listing ? (
          <p role="status" className="pt-4 text-muted">
            Opening…
          </p>
        ) : null}
        {empty ? (
          <p className="pt-4 text-muted">
            {term
              ? `Nothing here is called “${term}”.`
              : "This folder is empty."}
          </p>
        ) : null}
        {listing && !empty ? (
          <ul className="divide-y divide-line border-y border-line">
            {listing.folders.map((place) => (
              <li key={place.id}>
                <button
                  type="button"
                  onClick={() => setTrail([...trail, place])}
                  className="flex min-h-14 w-full items-center gap-4 text-left hover:bg-wash"
                >
                  <Folder className="size-5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {place.name}
                  </span>
                  <ChevronRight className="size-5 text-muted" />
                </button>
              </li>
            ))}
            {listing.files.map((file) => (
              <FileRow key={file.id} file={file} onPick={onPick} />
            ))}
          </ul>
        ) : null}
        {listing?.next && folder ? (
          <Button
            className="mt-5"
            disabled={loadingMore}
            onClick={() => loadMore(folder, listing.next ?? 1)}
          >
            Show more
          </Button>
        ) : null}
      </div>
    </Dialog>
  );
}

function Crumb({
  onClick,
  children,
}: {
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-9 px-1 text-muted hover:text-ink"
    >
      {children}
    </button>
  );
}

function FileRow({
  file,
  onPick,
}: {
  file: DriveChoice;
  onPick: (file: DriveChoice) => void;
}) {
  const kind = printableKind(file.name);
  const Icon =
    kind === "image" ? ImageIcon : kind === null ? FileIcon : FileText;
  return (
    <li>
      <button
        type="button"
        disabled={kind === null}
        onClick={() => onPick(file)}
        className="flex min-h-14 w-full items-center gap-4 text-left hover:bg-wash disabled:text-muted disabled:hover:bg-transparent"
      >
        <Icon className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        {kind === null ? (
          <span className="shrink-0 text-[15px]">Can’t be printed</span>
        ) : null}
      </button>
    </li>
  );
}
