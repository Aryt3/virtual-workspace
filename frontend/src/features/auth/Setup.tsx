import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/api/client";
import { firstName } from "@/api/hooks";
import type { PaKind } from "@/api/types";
import { ChoiceCards, getTimeZone, TagInput, TimeSelect, TimeZoneSelect, type ChoiceCardOption } from "@/components/app";
import { Button } from "@/components/ui/button";
import { useMe, useSession } from "@/session";
import { AuthLayout, Field } from "./AuthLayout";

export const PA_KINDS: ChoiceCardOption<PaKind>[] = [
  { value: "builtin", label: "Built-in", description: "Answers from the calendar you keep here. Shares free slots only." },
  { value: "dots", label: "Dots", description: "Your own dot answers for you. Connect it later in Settings." },
  { value: "grok", label: "Grok", description: "Your Grok Bot answers for you. Connect it later in Settings." },
];

/** First run, right after sign-up: what tasks to match you with, when you work, and who answers for you. */
export function SetupPage() {
  const me = useMe();
  const { finishSetup, setMe } = useSession();
  const [expertise, setExpertise] = useState<string[]>(me.expertise);
  const [tz, setTz] = useState(() => getBrowserZone() ?? me.timezone);
  const [start, setStart] = useState(me.work_start || "09:00");
  const [end, setEnd] = useState(me.work_end || "17:00");
  const [pa, setPa] = useState<PaKind>(me.pa_kind);
  const hoursOk = start < end;

  const save = useMutation({
    mutationFn: () => api.patchUser(me.id, { expertise, timezone: tz, work_start: start, work_end: end, pa_kind: pa }),
    onSuccess: (u) => {
      setMe(u);
      finishSetup();
    },
  });

  return (
    <AuthLayout wide title={`Welcome, ${firstName(me)}`} description="A minute of setup so tasks and meetings find you at the right time. You can change all of it in Settings.">
      <form
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (hoursOk) save.mutate();
        }}
      >
        <Field label="Expertise" htmlFor="expertise" hint="Used to offer you the tasks that fit. Press Enter after each one.">
          <TagInput id="expertise" value={expertise} onChange={setExpertise} placeholder="react, python, design…" />
        </Field>
        {/* Side by side: the whole form, with its button, has to fit a 900px-high screen. */}
        <div className="grid grid-cols-2 items-start gap-4">
          <Field label="Time zone" htmlFor="tz">
            <TimeZoneSelect id="tz" value={tz} onChange={setTz} />
          </Field>
          <Field label="Working hours" hint={hoursOk ? "Agents only text or call you inside these hours." : undefined}>
            <div className="flex items-center gap-2">
              <TimeSelect value={start} onChange={setStart} aria-label="Work starts" />
              <span className="text-muted-foreground">to</span>
              <TimeSelect value={end} onChange={setEnd} aria-label="Work ends" />
            </div>
            {!hoursOk && <p className="text-xs text-destructive">The end must be after the start.</p>}
          </Field>
        </div>
        <Field label="Personal assistant" hint="Your PA answers scheduling requests for you. It never shares what is in your calendar.">
          <ChoiceCards value={pa} onChange={setPa} options={PA_KINDS} aria-label="Personal assistant" />
        </Field>
        {save.isError && (
          <p role="alert" className="type-small text-destructive">
            {(save.error as Error).message}
          </p>
        )}
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="ghost" onClick={finishSetup}>
            Skip for now
          </Button>
          <Button disabled={!hoursOk || save.isPending}>{save.isPending ? "Saving…" : "Finish setup"}</Button>
        </div>
      </form>
    </AuthLayout>
  );
}

function getBrowserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return getTimeZone();
  }
}
