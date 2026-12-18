import { Inbox, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { toast } from "sonner";
import type { Decision, PaKind, User } from "@/api/types";
import {
  ChoiceCards,
  DecisionActions,
  DecisionToast,
  EmptyState,
  formatAgo,
  formatDate,
  formatDateTime,
  formatDuration,
  formatRange,
  formatTime,
  getTimeZone,
  NeedsYouBadge,
  PageActions,
  PageHeader,
  SourceIcon,
  StatusBadge,
  StatusDot,
  TagInput,
  TimeSelect,
  TimeZoneSelect,
  useBreadcrumb,
  UserAvatar,
  UserAvatarGroup,
  UserLabel,
} from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PA_KINDS } from "@/features/auth/Setup";

/*
 * /dev/kit: every token and shared building block on one page. Not linked from the navigation.
 * Phase two and reviewers use it to check that screens are built from the same parts.
 */

const person = (id: string, name: string): Pick<User, "id" | "name"> => ({ id, name });
const PEOPLE = [person("u-mara", "Mara Lindqvist"), person("u-tomasz", "Tomasz Wierzbicki"), person("u-aiko", "Aiko Brandt"), person("u-jonas", "Jonas Feld"), person("u-ada", "Ada Lovelace"), person("u-alan", "Alan Kay")];

const decision = (id: string, kind: string, question: string, options: string[], context: Decision["context"] = {}): Decision => ({
  id,
  user_id: "kit",
  kind,
  question,
  options,
  context,
  status: "pending",
  answer: null,
  answered_via: null,
  created_at: new Date(Date.now() - 4 * 60_000).toISOString(),
  answered_at: null,
});
const DECISIONS = [
  decision("kit-offer", "task_offer", "Take “Seat map component for the booking flow”? It needs frontend and accessibility.", ["accept", "delegate"]),
  decision("kit-meeting", "meeting_confirm", "Checkout review with the client, Tue 22 · 10:00–10:30. Confirm?", ["confirm", "decline"]),
  decision("kit-blocked", "agent_blocked", "The Stripe agent asks: should failed 3-D Secure payments retry automatically, or go back to the card form?", []),
];

const NEUTRALS = [
  ["background", "bg-background", "#FFFFFF page, cards"],
  ["subtle", "bg-subtle", "#FAFAFA sidebar, subtle fills"],
  ["accent / muted", "bg-accent", "#F4F4F5 hover, control fills"],
  ["border", "bg-border", "#E4E4E7 every edge"],
  ["border-strong", "bg-border-strong", "#D4D4D8 hover, emphasis"],
  ["placeholder", "bg-placeholder", "#A1A1AA"],
  ["muted-foreground", "bg-muted-foreground", "#71717A muted text"],
  ["foreground-secondary", "bg-foreground-secondary", "#52525B secondary text"],
  ["foreground / primary", "bg-foreground", "#18181B text, primary buttons"],
];
const BRAND = [
  ["brand", "bg-brand", "#4F46E5 the one accent"],
  ["brand-hover", "bg-brand-hover", "#4338CA"],
  ["brand-subtle", "bg-brand-subtle", "#EEF2FF"],
];
const STATUS_COLOURS = [
  ["status-running", "bg-status-running"],
  ["status-running-subtle", "bg-status-running-subtle"],
  ["status-attention", "bg-status-attention"],
  ["status-attention-text", "bg-status-attention-text"],
  ["status-attention-subtle", "bg-status-attention-subtle"],
  ["status-attention-border", "bg-status-attention-border"],
  ["status-done", "bg-status-done"],
  ["status-done-subtle", "bg-status-done-subtle"],
  ["status-failed", "bg-status-failed"],
  ["status-failed-subtle", "bg-status-failed-subtle"],
  ["status-failed-border", "bg-status-failed-border"],
  ["status-pending", "bg-status-pending"],
  ["status-paused", "bg-status-paused"],
];
const TYPE = [
  ["type-meta", "12/16, 500", "Meta, badges, timestamps"],
  ["type-small", "13/20, 400", "Secondary text, table cells, node summaries"],
  ["type-body", "14/20, 400", "Body, inputs, buttons"],
  ["type-title", "14/20, 500", "Card titles"],
  ["type-section", "16/24, 600", "Section titles"],
  ["type-page", "20/28, 600", "Page titles"],
  ["type-display", "24/32, 600", "Home headline numbers only"],
];
const STATUSES = ["running", "starting", "waiting", "done", "failed", "pending", "paused", "stopped", "collecting", "confirming", "scheduled", "open", "resolved"];
const SOURCES = ["platform", "docker", "pa", "dots", "grok", "external"];

export function KitPage() {
  useBreadcrumb([{ label: "Dev" }, { label: "Kit" }]);
  const [tags, setTags] = useState(["react", "accessibility"]);
  const [tz, setTz] = useState("Europe/Vienna");
  const [time, setTime] = useState("09:00");
  const [pa, setPa] = useState<PaKind>("builtin");
  const now = Date.now();
  const sample = new Date("2026-12-22T09:00:00Z");

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-10 p-6">
      <PageActions>
        <Button variant="outline" onClick={() => toast.custom((id) => <DecisionToast decision={DECISIONS[0]} onDone={() => toast.dismiss(id)} />, { duration: 20_000 })}>
          Show a decision toast
        </Button>
      </PageActions>
      <PageHeader title="Kit" description="Tokens and shared building blocks. If a screen needs something that is not here, add it here first." />

      <Section title="Colour" note="Neutral surfaces, one accent, colour only where it carries meaning. Amber means waiting on a person.">
        <Swatches items={NEUTRALS} />
        <Swatches items={BRAND} />
        <Swatches items={STATUS_COLOURS} />
      </Section>

      <Section title="Type" note="Geist for UI, Geist Mono for times, ids and logs. No 700, no uppercase labels.">
        <div className="grid gap-2">
          {TYPE.map(([cls, spec, use]) => (
            <div key={cls} className="flex items-baseline gap-4">
              <code className="w-28 shrink-0 font-mono text-xs text-muted-foreground">{cls}</code>
              <span className={cls}>Checkout review with the client</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {spec} · {use}
              </span>
            </div>
          ))}
          <div className="flex items-baseline gap-4">
            <code className="w-28 shrink-0 font-mono text-xs text-muted-foreground">font-mono</code>
            <span className="font-mono text-13">09:30 · run_8f2a41 · 0123456789</span>
          </div>
        </div>
      </Section>

      <Section title="Radius, borders, shadows" note="6 controls and badges, 8 cards and nodes, 12 dialogs and sheets. No shadows on cards. Dashed = pending agent or proposed slot. Hatching = private or busy.">
        <div className="flex flex-wrap items-end gap-4">
          <Box className="rounded-md" label="rounded-md 6" />
          <Box className="rounded-lg" label="rounded-lg 8" />
          <Box className="rounded-xl" label="rounded-xl 12" />
          <Box className="rounded-lg border-border-strong" label="border-strong" />
          <Box className="rounded-lg border-dashed border-border-strong" label="dashed" />
          <Box className="rounded-lg shadow-md" label="shadow-md menus" />
          <Box className="rounded-xl shadow-lg" label="shadow-lg dialogs" />
          <Box className="rounded-lg shadow-lift" label="shadow-lift drag" />
          <Box className="rounded-md bg-hatch" label="bg-hatch busy" />
          <Box className="rounded-md border-dashed border-status-attention bg-hatch-attention" label="bg-hatch-attention hold" />
          <Box className="rounded-lg bg-dot-grid" label="bg-dot-grid canvas" />
        </div>
      </Section>

      <Section title="Controls" note="shadcn as shipped, sized to the spec: 32px high, 28px small. Primary is near-black; the accent stays rare.">
        <div className="flex flex-wrap items-center gap-2">
          <Button>Deploy</Button>
          <Button variant="outline">Pause</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="destructive">Stop</Button>
          <Button variant="link">Link</Button>
          <Button size="sm">Small</Button>
          <Button size="sm" variant="outline">
            <Plus strokeWidth={1.5} />
            Add task
          </Button>
          <Button size="icon" variant="outline" aria-label="Add">
            <Plus strokeWidth={1.5} />
          </Button>
          <Button disabled>Disabled</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Input placeholder="Task title" className="w-56" />
          <ToggleGroup type="single" defaultValue="30" variant="outline">
            {["15", "30", "45", "60"].map((n) => (
              <ToggleGroupItem key={n} value={n} className="px-3 font-mono">
                {n}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Tabs defaultValue="activity">
            <TabsList>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="preview">Preview</TabsTrigger>
              <TabsTrigger value="details">Details</TabsTrigger>
            </TabsList>
          </Tabs>
          <Switch defaultChecked aria-label="Example switch" />
          <Badge variant="secondary">frontend</Badge>
          <Badge variant="outline">Brokered</Badge>
        </div>
        <div className="grid max-w-xl gap-3">
          <TagInput value={tags} onChange={setTags} aria-label="Expertise" />
          <div className="flex items-center gap-2">
            <TimeZoneSelect value={tz} onChange={setTz} className="w-72" />
            <TimeSelect value={time} onChange={setTime} aria-label="Time" />
          </div>
          <ChoiceCards value={pa} onChange={setPa} options={PA_KINDS} columns={3} aria-label="Personal assistant" />
        </div>
      </Section>

      <Section title="StatusBadge and StatusDot" note="Every status has a shape as well as a colour. Badge once per object; dot where space is tight.">
        <div className="grid grid-cols-[auto_auto_1fr] items-center gap-x-6 gap-y-2">
          {STATUSES.map((s) => (
            <Row key={s}>
              <code className="font-mono text-xs text-muted-foreground">{s}</code>
              <StatusDot status={s} />
              <span>
                <StatusBadge status={s} />
              </span>
            </Row>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <NeedsYouBadge />
          <StatusBadge status="running" label="Running · 12m" />
          <StatusBadge status="waiting" label="Offered to Mara" className="bg-transparent" />
        </div>
      </Section>

      <Section title="UserAvatar" note="A stable hue per person. The bot badge marks a PA speaking for its owner.">
        <div className="flex flex-wrap items-center gap-4">
          {[20, 24, 28, 32].map((size) => (
            <UserAvatar key={size} user={PEOPLE[0]} size={size} />
          ))}
          {PEOPLE.slice(1).map((p) => (
            <UserAvatar key={p.id} user={p} />
          ))}
          <UserAvatar user={null} size={20} />
          <UserAvatar user={PEOPLE[0]} size={24} pa />
          <UserAvatar user={PEOPLE[2]} size={32} pa />
          <UserAvatarGroup users={PEOPLE} />
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <UserLabel user={PEOPLE[0]} />
          <UserLabel user={PEOPLE[0]} pa />
          <UserLabel user={null} />
        </div>
      </Section>

      <Section title="SourceIcon" note="One monochrome icon per agent source; the name is in the tooltip.">
        <div className="flex items-center gap-6">
          {SOURCES.map((s) => (
            <span key={s} className="flex items-center gap-2">
              <SourceIcon source={s} />
              <code className="font-mono text-xs text-muted-foreground">{s}</code>
            </span>
          ))}
        </div>
      </Section>

      <Section title="DecisionActions" note="Inline options, Delegate as a combobox with the best match first, free text when there are no options. These samples are not real decisions, so answering them reports an error.">
        <div className="grid gap-3 md:grid-cols-3">
          {DECISIONS.map((d) => (
            <Card key={d.id} className="border-l-2 border-l-status-attention">
              <CardHeader>
                <CardTitle className="font-normal">{d.question}</CardTitle>
              </CardHeader>
              <CardContent>
                <DecisionActions decision={d} />
              </CardContent>
            </Card>
          ))}
        </div>
      </Section>

      <Section title="EmptyState and loading" note="Centred icon, one line, the primary action. Skeletons while loading. Never developer copy.">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border">
            <EmptyState icon={Inbox} title="Nothing needs you" description="Agents will ask here." action={<Button size="sm">Open the board</Button>} />
          </div>
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-4/5" />
            <Skeleton className="h-9 w-3/5" />
          </div>
        </div>
      </Section>

      <Section title="PageHeader" note="Title row inside the page. The one main action of a page goes in the top bar with PageActions.">
        <div className="rounded-lg border p-6">
          <PageHeader title="Seat map component" description="Halden Ferries booking rebuild" meta={<StatusBadge status="running" label="Running · 12m" />}>
            <Button variant="outline" size="sm">
              Pause
            </Button>
          </PageHeader>
        </div>
      </Section>

      <Section title="Dates and times" note={`One formatter, 24h, in the user's time zone (now ${getTimeZone()}).`}>
        <div className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 font-mono text-13">
          <span className="text-muted-foreground">formatTime</span>
          <span>{formatTime(sample)}</span>
          <span className="text-muted-foreground">formatDate</span>
          <span>{formatDate(sample)}</span>
          <span className="text-muted-foreground">formatDateTime</span>
          <span>{formatDateTime(sample)}</span>
          <span className="text-muted-foreground">formatRange</span>
          <span>{formatRange(sample, new Date(sample.getTime() + 3600_000))}</span>
          <span className="text-muted-foreground">formatTime(…, "Europe/London")</span>
          <span>{formatTime(sample, "Europe/London")}</span>
          <span className="text-muted-foreground">formatAgo</span>
          <span>
            {formatAgo(now - 20_000)} · {formatAgo(now - 5 * 60_000)} · {formatAgo(now - 3 * 3600_000)} · {formatAgo(now - 2 * 86400_000)}
          </span>
          <span className="text-muted-foreground">formatDuration</span>
          <span>
            {formatDuration(now - 42_000, now)} · {formatDuration(now - 12 * 60_000, now)} · {formatDuration(now - 65 * 60_000, now)}
          </span>
        </div>
      </Section>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="grid gap-4">
      <div className="border-b pb-2">
        <h2 className="type-section">{title}</h2>
        {note && <p className="type-small text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="contents">{children}</div>;
}

function Swatches({ items }: { items: string[][] }) {
  return (
    <div className="grid grid-cols-3 gap-x-6 gap-y-2 lg:grid-cols-4">
      {items.map(([name, cls, note]) => (
        <div key={name} className="flex items-center gap-2.5">
          <span className={`size-8 shrink-0 rounded-md border ${cls}`} />
          <span className="grid min-w-0 leading-tight">
            <code className="truncate font-mono text-xs">{name}</code>
            {note && <span className="truncate text-xs text-muted-foreground">{note}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

function Box({ className, label }: { className: string; label: string }) {
  return (
    <div className="grid gap-1.5">
      <div className={`h-14 w-28 border bg-background ${className}`} />
      <code className="font-mono text-xs text-muted-foreground">{label}</code>
    </div>
  );
}
