import { useState } from "react";
import { TagInput, UserAvatar } from "@/components/app";
import { Input } from "@/components/ui/input";
import { useMe } from "@/session";
import { Field, Group, SaveButton, Section, useSaveProfile } from "./parts";

export function ProfileSection() {
  const me = useMe();
  const [name, setName] = useState(me.name);
  const [expertise, setExpertise] = useState(me.expertise);
  const save = useSaveProfile("Profile saved");
  const dirty = name.trim() !== me.name || expertise.join("\n") !== me.expertise.join("\n");

  return (
    <Section title="Profile" description="How you appear to the team, and what the workspace matches you with.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate({ name: name.trim(), expertise });
        }}
      >
        <Group footer={<SaveButton pending={save.isPending} disabled={!dirty || !name.trim()} />}>
          <div className="flex items-center gap-3">
            <UserAvatar user={{ id: me.id, name: name.trim() || me.name }} size={40} />
            <div className="min-w-0">
              <p className="type-title truncate">{name.trim() || me.name}</p>
              <p className="type-small truncate text-muted-foreground">{me.username ? `@${me.username}` : me.email}</p>
            </div>
          </div>
          <Field label="Name" htmlFor="profile-name">
            <Input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </Field>
          <Field label="Expertise" htmlFor="profile-expertise" hint="Tasks are offered to the person whose expertise fits best. Press Enter after each one.">
            <TagInput id="profile-expertise" value={expertise} onChange={setExpertise} placeholder="react, python, design…" />
          </Field>
        </Group>
      </form>
    </Section>
  );
}
