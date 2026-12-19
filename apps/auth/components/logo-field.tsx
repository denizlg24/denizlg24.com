"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { Button } from "@repo/ui/button";
import { Loader2, Upload } from "lucide-react";
import { useId, useRef, useState } from "react";
import { readLogo } from "@/lib/logo-file";
import { AppLogo } from "./parts";

/** An app's logo: the tile, Upload and Remove. Each change goes to `onChange`. */
export function LogoField({
  name,
  logoUrl,
  onChange,
  disabled = false,
}: {
  name: string;
  logoUrl: string | null;
  onChange: (logoUrl: string | null) => Promise<void> | void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const apply = async (next: () => Promise<string | null>) => {
    setPending(true);
    setFailure(null);
    try {
      await onChange(await next());
    } catch (error) {
      setFailure(
        error instanceof Error && error.name === "EncodingError"
          ? "This image could not be read."
          : errorMessage(error),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <AppLogo name={name} logoUrl={logoUrl} size="md" />
        <input
          ref={input}
          id={inputId}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          disabled={disabled || pending}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void apply(() => readLogo(file));
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || pending}
          onClick={() => input.current?.click()}
        >
          {pending ? <Loader2 className="animate-spin" /> : <Upload />}
          Upload
        </Button>
        {logoUrl ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled || pending}
            onClick={() => void apply(async () => null)}
          >
            Remove
          </Button>
        ) : null}
      </div>
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">PNG, JPEG or WebP, 5 MB</p>
      )}
    </div>
  );
}
