"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Dialog } from "@/components/dialog";
import { UploadIcon } from "@/components/icons";
import { getJson, messageOf } from "@/lib/api";

export function ImportProject({
  open,
  link,
  onClose,
}: {
  open: boolean;
  link: string;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} title="Import">
      <Form link={link} />
    </Dialog>
  );
}

function Form({ link }: { link: string }) {
  const router = useRouter();
  const [url, setUrl] = useState(link);
  const [busy, setBusy] = useState<"zip" | "link" | null>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState("");

  const run = async (
    kind: "zip" | "link",
    path: string,
    init: RequestInit & { json?: object },
  ) => {
    setBusy(kind);
    setProblem("");
    try {
      const { id } = await getJson<{ id: string }>(path, {
        method: "POST",
        ...init,
      });
      router.push(`/doc/${id}`);
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(null);
    }
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setProblem("Choose a ZIP of the project’s source.");
      return;
    }
    void run(
      "zip",
      `/api/projects/import?name=${encodeURIComponent(file.name)}`,
      { body: file, headers: { "content-type": "application/zip" } },
    );
  };

  return (
    <div className="import-project">
      <label
        className="drop"
        data-over={over}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          if (!busy) upload(event.dataTransfer.files[0]);
        }}
      >
        <input
          type="file"
          accept=".zip,application/zip"
          className="sr"
          disabled={busy !== null}
          onChange={(event) => upload(event.target.files?.[0])}
        />
        <UploadIcon />
        <strong>{busy === "zip" ? "Unpacking…" : "Drop a source ZIP"}</strong>
        <span>In Overleaf: Menu, then Download, then Source. Up to 50 MB.</span>
      </label>
      <form
        className="named"
        onSubmit={(event) => {
          event.preventDefault();
          void run("link", "/api/projects/import", {
            json: { url: url.trim() },
          });
        }}
      >
        <label htmlFor="template-link">Or an Overleaf template link</label>
        <div className="row">
          <input
            id="template-link"
            className="field"
            type="url"
            required
            placeholder="https://www.overleaf.com/latex/templates/…"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <button type="submit" className="button" disabled={busy !== null}>
            {busy === "link" ? "Fetching…" : "Import"}
          </button>
        </div>
        <p className="problem" role="alert">
          {problem}
        </p>
      </form>
    </div>
  );
}
