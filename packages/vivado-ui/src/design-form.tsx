"use client";

import {
  VIVADO_FLATTEN_MODES,
  VIVADO_PLACE_DIRECTIVES,
  VIVADO_ROUTE_DIRECTIVES,
  VIVADO_SYNTH_DIRECTIVES,
  type VivadoDesign,
  type VivadoDesignPatch,
  type VivadoPart,
  type VivadoProjectFiles,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Checkbox } from "@repo/ui/checkbox";
import { Input } from "@repo/ui/input";
import { Section } from "@repo/ui/section";
import { Switch } from "@repo/ui/switch";
import { Textarea } from "@repo/ui/textarea";
import { cn } from "@repo/ui/utils";
import { X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  designPatchError,
  type PairRow,
  pairsFromRecord,
  parseLines,
  recordFromPairs,
} from "./design";
import { LABEL_CLASS } from "./marks";
import { Picker, type PickerOption } from "./picker";
import {
  ALL,
  errorMessage,
  partsQuery,
  type QueryState,
  useVivadoQuery,
} from "./query";

const SAVE_DELAY_MS = 800;

type SaveDesign = (patch: VivadoDesignPatch) => Promise<void>;

const FormContext = createContext<{
  design: VivadoDesign;
  save: SaveDesign;
} | null>(null);

function useForm() {
  const form = useContext(FormContext);
  if (!form) throw new Error("Design fields need a DesignForm");
  return form;
}

/**
 * A draft over a saved value: valid edits save after a pause, on blur and when
 * the field goes away. The draft stays on screen until its own save answered.
 */
function useAutosave<D>({
  saved,
  toPatch,
}: {
  saved: D;
  toPatch: (draft: D) => VivadoDesignPatch | { error: string };
}) {
  const { save } = useForm();
  const [draft, setDraft] = useState<{ value: D } | null>(null);
  const value = draft ? draft.value : saved;
  const patch = toPatch(value);
  const error =
    "error" in patch ? String(patch.error) : draft && designPatchError(patch);

  const commit = async () => {
    if (!draft || error || "error" in patch) return;
    if (JSON.stringify(draft.value) !== JSON.stringify(saved)) {
      try {
        await save(patch);
      } catch (cause) {
        toast.error(errorMessage(cause));
        return;
      }
    }
    setDraft((current) => (current === draft ? null : current));
  };

  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
  });
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(() => void latest.current(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft]);
  useEffect(() => () => void latest.current(), []);

  return {
    value,
    error: error || null,
    change: (next: D) => setDraft({ value: next }),
    flush: () => void latest.current(),
  };
}

export function FieldRow({
  label,
  htmlFor,
  error,
  aside,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string | null;
  /** Under the label: a match count. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
      <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0.5 sm:pt-2">
        <label htmlFor={htmlFor} className="text-xs text-muted-foreground">
          {label}
        </label>
        {aside}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        {children}
        {error ? (
          <p role="alert" className="text-xs text-status-critical">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

type NullableField = "xpr" | "top" | "part" | "simTop" | "script";

function ChoiceField({
  label,
  field,
  options,
  placeholder = options.length > 0 ? `${options.length} found` : undefined,
  emptyLabel,
}: {
  label: string;
  field: NullableField;
  options: readonly PickerOption[];
  placeholder?: string;
  emptyLabel?: string;
}) {
  const id = useId();
  const { design, save } = useForm();
  return (
    <FieldRow label={label} htmlFor={id}>
      <Picker
        id={id}
        mono
        clearable
        label={label}
        value={design[field]}
        placeholder={placeholder}
        options={options}
        emptyLabel={emptyLabel}
        validate={(text) => designPatchError({ [field]: text })}
        onChange={(value) =>
          void save({ [field]: value }).catch((error: unknown) =>
            toast.error(errorMessage(error)),
          )
        }
      />
    </FieldRow>
  );
}

function DirectiveField<K extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: K;
  options: readonly K[];
  onChange: (value: K) => Promise<void>;
}) {
  const id = useId();
  return (
    <FieldRow label={label} htmlFor={id}>
      <Picker
        id={id}
        label={label}
        value={value}
        options={options.map((option) => ({ value: option }))}
        onChange={(next) => {
          const choice = options.find((option) => option === next);
          if (!choice) return;
          void onChange(choice).catch((error: unknown) =>
            toast.error(errorMessage(error)),
          );
        }}
      />
    </FieldRow>
  );
}

type ListField =
  | "sources"
  | "constraints"
  | "simSources"
  | "ip"
  | "includeDirs"
  | "scriptArgs";

function LinesField({
  label,
  field,
  matched,
}: {
  label: string;
  field: ListField;
  /** What the saved globs match; undefined for lists that are not globs. */
  matched?: readonly string[];
}) {
  const id = useId();
  const { design } = useForm();
  const [listing, setListing] = useState(false);
  const text = useAutosave({
    saved: design[field].join("\n"),
    toPatch: (draft) => ({ [field]: parseLines(draft) }),
  });
  return (
    <FieldRow
      label={label}
      htmlFor={id}
      error={text.error}
      aside={
        matched ? (
          <button
            type="button"
            aria-expanded={listing}
            disabled={matched.length === 0}
            onClick={() => setListing(!listing)}
            className={cn(
              "rounded-sm text-[11px] tabular-nums underline-offset-2 enabled:hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              matched.length > 0
                ? "text-accent-strong"
                : "text-muted-foreground",
            )}
          >
            {matched.length} {matched.length === 1 ? "file" : "files"}
          </button>
        ) : null
      }
    >
      <Textarea
        id={id}
        value={text.value}
        spellCheck={false}
        autoCapitalize="off"
        aria-invalid={text.error ? true : undefined}
        onChange={(event) => text.change(event.target.value)}
        onBlur={text.flush}
        className="min-h-8 py-1.5 font-mono text-xs text-accent-strong md:text-xs"
      />
      {listing && matched && matched.length > 0 ? (
        <ul className="max-h-48 overflow-y-auto py-1 font-mono text-[11px] leading-5 text-muted-foreground">
          {matched.map((path) => (
            <li key={path} className="truncate">
              {path}
            </li>
          ))}
        </ul>
      ) : null}
    </FieldRow>
  );
}

const BLANK: PairRow = { name: "", value: "" };

function PairsField({
  label,
  field,
}: {
  label: string;
  field: "defines" | "generics";
}) {
  const { design } = useForm();
  const pairs = useAutosave<PairRow[]>({
    saved: pairsFromRecord(design[field]),
    toPatch: (draft) => {
      const result = recordFromPairs(draft);
      return "error" in result ? result : { [field]: result.record };
    },
  });
  const rows = [...pairs.value, BLANK];
  const edit = (index: number, patch: Partial<PairRow>) =>
    pairs.change(
      rows
        .map((row, at) => (at === index ? { ...row, ...patch } : row))
        .filter((row, at) => at < rows.length - 1 || row.name || row.value),
    );
  return (
    <FieldRow label={label} error={pairs.error}>
      <fieldset
        aria-label={label}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) pairs.flush();
        }}
        className="flex flex-col gap-1.5"
      >
        {rows.map((row, index) => (
          <div key={index} className="flex items-center gap-1.5">
            <Input
              value={row.name}
              placeholder="NAME"
              aria-label={`${label} ${index + 1} name`}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => edit(index, { name: event.target.value })}
              className="font-mono text-xs text-accent-strong placeholder:text-muted-foreground/60 md:text-xs"
            />
            <Input
              value={row.value}
              placeholder="value"
              aria-label={`${label} ${index + 1} value`}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(event) => edit(index, { value: event.target.value })}
              className="font-mono text-xs text-accent-strong placeholder:text-muted-foreground/60 md:text-xs"
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${row.name || "row"}`}
              className={cn(
                "text-muted-foreground",
                index === rows.length - 1 && "invisible",
              )}
              onClick={() =>
                pairs.change(pairs.value.filter((_, at) => at !== index))
              }
            >
              <X />
            </Button>
          </div>
        ))}
      </fieldset>
    </FieldRow>
  );
}

function TimeField() {
  const id = useId();
  const { design } = useForm();
  const time = useAutosave({
    saved: design.simTime,
    toPatch: (draft) => ({ simTime: draft.trim() }),
  });
  return (
    <FieldRow label="Run time" htmlFor={id} error={time.error}>
      <Input
        id={id}
        value={time.value}
        aria-invalid={time.error ? true : undefined}
        onChange={(event) => time.change(event.target.value)}
        onBlur={time.flush}
        className="max-w-40 font-mono text-xs text-accent-strong md:text-xs"
      />
    </FieldRow>
  );
}

export function partOptions(parts: readonly VivadoPart[]): PickerOption[] {
  return parts.map((part) => ({
    value: part.name,
    group: part.family,
    keywords: [part.family, part.device, part.package, part.speed],
    hint: `${part.device} · ${part.package} · ${part.speed}`,
  }));
}

/** The first read of the parts starts Vivado, so it is asked again until it has. */
export function useParts() {
  const parts = useVivadoQuery(partsQuery, ALL, {
    interval: (data) =>
      data && (!data.refreshing || data.parts.length > 0) ? 3_600_000 : 3_000,
  });
  return {
    options: partOptions(parts.data?.parts ?? []),
    emptyLabel:
      parts.error ??
      (!parts.data || (parts.data.refreshing && parts.data.parts.length === 0)
        ? "Reading parts…"
        : "No matches"),
  };
}

const toOptions = (values: readonly string[]): PickerOption[] =>
  values.map((value) => ({ value }));

export function DesignForm({
  design,
  save,
  files,
}: {
  design: VivadoDesign;
  save: SaveDesign;
  files: QueryState<VivadoProjectFiles>;
}) {
  const parts = useParts();
  const found = files.data;
  const physOptId = useId();
  const outOfContextId = useId();
  const sources = (
    <LinesField
      label="Sources"
      field="sources"
      matched={found?.matched.sources}
    />
  );
  const simSources = (
    <LinesField
      label="Simulation sources"
      field="simSources"
      matched={found?.matched.simSources}
    />
  );
  const includeDirs = (
    <LinesField label="Include directories" field="includeDirs" />
  );
  const parameters = (
    <>
      <PairsField label="Generics" field="generics" />
      <PairsField label="Defines" field="defines" />
    </>
  );
  return (
    <FormContext.Provider value={{ design, save }}>
      <div className="@container">
        <div className="grid grid-cols-1 gap-x-12 gap-y-8 @4xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-8">
            <Section title="Target">
              <ChoiceField
                label="Part"
                field="part"
                options={parts.options}
                placeholder="None"
                emptyLabel={parts.emptyLabel}
              />
              <ChoiceField
                label="Top"
                field="top"
                options={toOptions(found?.tops ?? [])}
              />
              <ChoiceField
                label="Vivado project"
                field="xpr"
                options={toOptions(found?.xprs ?? [])}
              />
            </Section>
            {design.xpr ? null : (
              <Section title="Files">
                {sources}
                <LinesField
                  label="Constraints"
                  field="constraints"
                  matched={found?.matched.constraints}
                />
                {simSources}
                <LinesField label="IP" field="ip" matched={found?.matched.ip} />
                {includeDirs}
              </Section>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-8">
            {design.xpr ? null : (
              <Section title="Parameters">{parameters}</Section>
            )}
            {design.xpr ? null : (
              <Section title="Directives">
                <DirectiveField
                  label="Synthesis"
                  value={design.synthDirective}
                  options={VIVADO_SYNTH_DIRECTIVES}
                  onChange={(synthDirective) => save({ synthDirective })}
                />
                <DirectiveField
                  label="Flatten hierarchy"
                  value={design.flatten}
                  options={VIVADO_FLATTEN_MODES}
                  onChange={(flatten) => save({ flatten })}
                />
                <FieldRow label="Out of context" htmlFor={outOfContextId}>
                  <span className="flex h-8 items-center">
                    <Switch
                      id={outOfContextId}
                      checked={design.outOfContext}
                      onCheckedChange={(outOfContext) =>
                        void save({ outOfContext }).catch((error: unknown) =>
                          toast.error(errorMessage(error)),
                        )
                      }
                    />
                  </span>
                </FieldRow>
                <DirectiveField
                  label="Place"
                  value={design.placeDirective}
                  options={VIVADO_PLACE_DIRECTIVES}
                  onChange={(placeDirective) => save({ placeDirective })}
                />
                <DirectiveField
                  label="Route"
                  value={design.routeDirective}
                  options={VIVADO_ROUTE_DIRECTIVES}
                  onChange={(routeDirective) => save({ routeDirective })}
                />
                <FieldRow label="phys_opt_design" htmlFor={physOptId}>
                  <span className="flex h-8 items-center">
                    <Checkbox
                      id={physOptId}
                      checked={design.physOpt}
                      onCheckedChange={(checked) =>
                        void save({ physOpt: checked === true }).catch(
                          (error: unknown) => toast.error(errorMessage(error)),
                        )
                      }
                    />
                  </span>
                </FieldRow>
              </Section>
            )}
            <Section title="Simulation">
              {design.xpr ? (
                <>
                  {sources}
                  {simSources}
                  {includeDirs}
                  {parameters}
                </>
              ) : null}
              <ChoiceField
                label="Top"
                field="simTop"
                options={toOptions(found?.simTops ?? [])}
              />
              <TimeField />
            </Section>
            <Section title="Script">
              <ChoiceField
                label="File"
                field="script"
                options={toOptions(found?.scripts ?? [])}
              />
              <LinesField label="Arguments" field="scriptArgs" />
            </Section>
          </div>
        </div>
        {files.error ? (
          <p className={cn(LABEL_CLASS, "pt-6 text-status-critical")}>
            {files.error}
          </p>
        ) : null}
      </div>
    </FormContext.Provider>
  );
}
