/** Kaipu's own data on a person, in the slots Admin Kit's People section leaves for it. */
import { useCallback, useState } from "react";
import type { AdminPanelProps, ListedPerson } from "niway-admin-kit/admin";
import { Badge, Button, ButtonRow, Cluster, FieldRow, Text } from "niway-admin-kit/ui";
import { personFromPanel, planSummary, storageText } from "./people-api";
import type { Person, PlanSubscription } from "./people-api";
import { PlanDrawer } from "./plan-drawer";

function PlanText({ subscription }: { subscription: PlanSubscription | null }) {
  const summary = planSummary(subscription);
  return (
    <Cluster gap="sm">
      <Badge tone={summary.plan === "Pro" ? "accent" : "neutral"}>{summary.plan}</Badge>
      {summary.detail ? (
        <Text small muted>
          {summary.detail}
        </Text>
      ) : null}
    </Cluster>
  );
}

type PlanButtonProps = { listed: ListedPerson; label: string; refresh: () => void };

function PlanButton({ listed, label, refresh }: PlanButtonProps) {
  // The drawer reads the person again after each change; the list only catches up once it closes.
  const [open, setOpen] = useState<Person | null>(null);
  const person = personFromPanel(listed);

  const onPersonChange = useCallback(
    (_id: string, next: Person | null) => {
      setOpen((current) => (current ? next : null));
      if (!next) refresh();
    },
    [refresh],
  );

  function close(wrote: boolean) {
    if (wrote || open?.subscription?.updatedAt !== person?.subscription?.updatedAt) refresh();
    setOpen(null);
  }

  if (!person) return null;
  return (
    <>
      <Button size="sm" aria-label={`${label}: ${person.name}`} onClick={() => setOpen(person)}>
        {label}
      </Button>
      {open ? <PlanDrawer person={open} onClose={close} onPersonChange={onPersonChange} /> : null}
    </>
  );
}

export const personPlan: NonNullable<AdminPanelProps["people"]> = {
  renderRowMeta: (listed) => {
    const person = personFromPanel(listed);
    if (!person) return null;
    return (
      <Cluster gap="sm">
        <PlanText subscription={person.subscription} />
        <Text small muted>
          {storageText(person.storage)}
        </Text>
      </Cluster>
    );
  },
  renderRowActions: (listed, { refresh }) => (
    <PlanButton listed={listed} label="Plan" refresh={refresh} />
  ),
  renderUserDetail: (listed, { refresh }) => {
    const person = personFromPanel(listed);
    if (!person) return null;
    return (
      <>
        <FieldRow label="Plan">
          <PlanText subscription={person.subscription} />
        </FieldRow>
        <FieldRow label="Storage">{storageText(person.storage)}</FieldRow>
        <ButtonRow>
          <PlanButton listed={listed} label="Change plan" refresh={refresh} />
        </ButtonRow>
      </>
    );
  },
};
