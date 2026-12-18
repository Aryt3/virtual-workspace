import { useState } from "react";
import { TimeSelect, TimeZoneSelect } from "@/components/app";
import { useMe } from "@/session";
import { Field, Group, SaveButton, Section, useSaveProfile } from "./parts";

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function WorkingHoursSection() {
  const me = useMe();
  const [tz, setTz] = useState(me.timezone);
  const [start, setStart] = useState(me.work_start);
  const [end, setEnd] = useState(me.work_end);
  const save = useSaveProfile("Working hours saved");
  const valid = start < end;
  const dirty = tz !== me.timezone || start !== me.work_start || end !== me.work_end;

  return (
    <Section title="Working hours" description="When you can be reached. Every time in the workspace is shown in your time zone.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save.mutate({ timezone: tz, work_start: start, work_end: end });
        }}
      >
        <Group footer={<SaveButton pending={save.isPending} disabled={!dirty || !valid} />}>
          <Field label="Time zone" htmlFor="hours-tz">
            <TimeZoneSelect id="hours-tz" value={tz} onChange={setTz} className="max-w-sm" />
          </Field>
          <Field
            label="Hours, Monday to Friday"
            error={valid ? undefined : "The end must be after the start."}
            hint="Your PA offers meeting slots inside these hours, and agents only text or call you then. Anything outside them is asked first."
          >
            <div className="flex items-center gap-2">
              <TimeSelect value={start} onChange={setStart} aria-label="Work starts" />
              <span className="text-muted-foreground">to</span>
              <TimeSelect value={end} onChange={setEnd} aria-label="Work ends" />
            </div>
          </Field>
          {/* The day at a glance: the same white band the calendar draws. */}
          <div aria-hidden>
            <div className="relative h-2 overflow-hidden rounded-full bg-muted">
              {valid && <div className="absolute inset-y-0 bg-brand" style={{ left: `${(minutes(start) / 1440) * 100}%`, width: `${((minutes(end) - minutes(start)) / 1440) * 100}%` }} />}
            </div>
            <div className="mt-1 flex justify-between font-mono text-xs text-muted-foreground">
              {["00:00", "06:00", "12:00", "18:00", "24:00"].map((t) => (
                <span key={t}>{t}</span>
              ))}
            </div>
          </div>
        </Group>
      </form>
    </Section>
  );
}
