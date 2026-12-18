import { Check, ChevronsUpDown, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/*
 * The inputs the product needs that shadcn does not ship. No native date, time or datetime inputs anywhere:
 * times are picked with TimeSelect, days with the shadcn Calendar in a Popover.
 */

// ---- tags (expertise) --------------------------------------------------------------

interface TagInputProps {
  value: string[];
  onChange(next: string[]): void;
  placeholder?: string;
  id?: string;
  "aria-label"?: string;
}

/** Free-form tags. Enter or comma adds, Backspace on an empty field removes the last one. */
export function TagInput({ value, onChange, placeholder = "Add a skill", id, ...rest }: TagInputProps) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim().toLowerCase();
    if (t && !value.includes(t)) onChange([...value, t]);
    setDraft("");
  };
  return (
    <div
      data-slot="tag-input"
      className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-md border border-input bg-transparent px-1.5 py-1 transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
    >
      {value.map((t) => (
        <span key={t} className="type-meta inline-flex h-5 items-center gap-0.5 rounded-md bg-muted pr-0.5 pl-1.5 text-foreground-secondary">
          {t}
          <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground">
            <X className="size-3" strokeWidth={1.5} />
          </button>
        </span>
      ))}
      <input
        id={id}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={add}
        placeholder={value.length ? "" : placeholder}
        aria-label={rest["aria-label"]}
        className="h-5 min-w-24 flex-1 bg-transparent px-1 text-sm outline-none"
      />
    </div>
  );
}

// ---- time of day ---------------------------------------------------------------------

const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** A time of day as "HH:MM", in half-hour steps (24h). Replaces <input type="time">. */
export function TimeSelect({ value, onChange, id, className, ...rest }: { value: string; onChange(next: string): void; id?: string; className?: string; "aria-label"?: string }) {
  const options = HALF_HOURS.includes(value) ? HALF_HOURS : [...HALF_HOURS, value].sort();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label={rest["aria-label"]} className={cn("w-24 font-mono tabular-nums", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-64">
        {options.map((t) => (
          <SelectItem key={t} value={t} className="font-mono tabular-nums">
            {t}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---- time zone -----------------------------------------------------------------------

const ZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return ["Europe/Vienna", "Europe/London", "Europe/Berlin", "America/New_York", "UTC"];
  }
})();

function offsetLabel(tz: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
    return part?.value.replace("GMT", "UTC") ?? "";
  } catch {
    return "";
  }
}

/** Searchable IANA time zone picker. */
export function TimeZoneSelect({ value, onChange, id, className }: { value: string; onChange(next: string): void; id?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const zones = useMemo(() => (ZONES.includes(value) ? ZONES : [value, ...ZONES]), [value]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className={cn("w-full justify-between font-normal", className)}>
          <span className="truncate">{value.replace(/_/g, " ")}</span>
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{offsetLabel(value)}</span>
          <ChevronsUpDown className="text-muted-foreground" strokeWidth={1.5} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-72 p-0">
        <Command>
          <CommandInput placeholder="Search a city or region…" />
          <CommandList>
            <CommandEmpty>No time zone by that name.</CommandEmpty>
            <CommandGroup>
              {open &&
                zones.map((z) => (
                  <CommandItem
                    key={z}
                    value={z.replace(/_/g, " ")}
                    onSelect={() => {
                      onChange(z);
                      setOpen(false);
                    }}
                  >
                    <span className="flex-1 truncate">{z.replace(/_/g, " ")}</span>
                    {z === value && <Check className="text-brand" strokeWidth={1.5} />}
                  </CommandItem>
                ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ---- segmented control -------------------------------------------------------------------

export interface Segment<T extends string> {
  value: T;
  label: string;
  /** For labels that are only a number or a glyph. */
  "aria-label"?: string;
}

/**
 * The one segmented control: a few exclusive values in a row (Day / Week, My week / Team, 15 / 30 / 45 / 60).
 * Every switch between views or values of this kind uses it, so they all look the same. One value is always on.
 * Tabs are for panels of content (the task inspector), not for this.
 */
export function SegmentedControl<T extends string>({ value, onChange, options, mono, className, ...rest }: { value: T; onChange: (next: T) => void; options: Segment<NoInfer<T>>[]; /** Digits only. */ mono?: boolean; className?: string; "aria-label": string }) {
  return (
    <ToggleGroup data-slot="segmented-control" type="single" variant="outline" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={rest["aria-label"]} className={className}>
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          aria-label={o["aria-label"]}
          className={cn("px-3 font-normal text-muted-foreground data-[state=on]:bg-accent data-[state=on]:font-medium data-[state=on]:text-foreground", mono && "font-mono tabular-nums")}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

// ---- choice cards ----------------------------------------------------------------------

export interface ChoiceCardOption<T extends string> {
  value: T;
  label: string;
  /** One line. */
  description: string;
  /** Before the label. */
  icon?: ReactNode;
  /** A small line under the description. */
  note?: ReactNode;
  /** Right-aligned: the option's state ("Connected"). */
  badge?: ReactNode;
}

/** Radio cards: a few exclusive options with one line each (PA kind, meeting mode). The only radio-card implementation. */
export function ChoiceCards<T extends string>({ value, onChange, options, columns = 1, disabled, ...rest }: { value: T; onChange: (next: T) => void; options: ChoiceCardOption<NoInfer<T>>[]; columns?: 1 | 2 | 3; disabled?: boolean; "aria-label"?: string }) {
  return (
    <div
      data-slot="choice-cards"
      role="radiogroup"
      aria-label={rest["aria-label"]}
      className={cn("grid gap-2", columns === 2 && "grid-cols-2", columns === 3 && "grid-cols-3")}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => !on && onChange(o.value)}
            className={cn(
              "flex items-start gap-2.5 rounded-lg border p-3 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
              on ? "border-brand bg-brand-subtle/50" : "hover:border-border-strong",
            )}
          >
            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on ? "border-brand" : "border-border-strong")}>
              {on && <span className="size-2 rounded-full bg-brand" />}
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex items-center gap-2">
                {o.icon}
                <span className="type-title">{o.label}</span>
              </span>
              <span className="type-small text-muted-foreground">{o.description}</span>
              {o.note && <span className="mt-1 flex items-center gap-1.5 text-xs text-foreground-secondary">{o.note}</span>}
            </span>
            {o.badge}
          </button>
        );
      })}
    </div>
  );
}
