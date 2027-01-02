import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Cluster,
  ConfirmDialog,
  DataTable,
  Drawer,
  DrawerBody,
  EmptyState,
  FormField,
  FormStack,
  Heading,
  Select,
  Stack,
  Text,
  Textarea,
  useToast,
} from "niway-admin-kit/ui";
import type { DataTableColumn, SelectOption } from "niway-admin-kit/ui";
import {
  canRemovePlan,
  describeOpsError,
  formatPlanDate,
  grantPlan,
  isPlanResultSuccess,
  planChangeText,
  planHistory,
  planHistorySummary,
  planResultMessage,
  planSourceText,
  planSummary,
  removePlan,
  storageText,
} from "./people-api";
import type { Person, PlanEvent, PlanGrantInput } from "./people-api";

type DurationValue = "none" | "1" | "3" | "6" | "12";

const DURATION_OPTIONS: readonly SelectOption<DurationValue>[] = [
  { value: "none", label: "No end date" },
  { value: "1", label: "1 month" },
  { value: "3", label: "3 months" },
  { value: "6", label: "6 months" },
  { value: "12", label: "12 months" },
];

const monthsFor = (duration: DurationValue): number | null =>
  duration === "none" ? null : Number(duration);

const historyColumns: DataTableColumn<PlanEvent>[] = [
  { id: "createdAt", header: "Date", cell: (row) => formatPlanDate(row.createdAt) },
  { id: "kind", header: "Change", cell: (row) => planChangeText(row.kind) },
  {
    id: "months",
    header: "Months",
    cell: (row) => (row.months === null ? "-" : String(row.months)),
  },
  {
    id: "periodEnd",
    header: "Ends",
    cell: (row) => (row.periodEnd === null ? "No end date" : formatPlanDate(row.periodEnd)),
  },
  { id: "source", header: "How", cell: (row) => planSourceText(row.source) },
  { id: "note", header: "Reason", cell: (row) => row.note ?? "-" },
];

type PlanDrawerProps = {
  person: Person;
  /** `wrote`: a plan change was sent, so what the list shows may be old. */
  onClose: (wrote: boolean) => void;
  onPersonChange: (id: string, person: Person | null) => void;
};

export function PlanDrawer({ person, onClose, onPersonChange }: PlanDrawerProps) {
  const toast = useToast();
  const subscription = person.subscription;
  const isPro = subscription?.plan === "pro" && subscription.inForce;
  const manualOrNone = !subscription || subscription.provider === "manual";
  const openEndedPro = isPro && subscription?.currentPeriodEnd === null;
  const canEdit = manualOrNone && !openEndedPro;
  const canRemove = canRemovePlan(subscription);

  const [events, setEvents] = useState<PlanEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [duration, setDuration] = useState<DurationValue>(() => (isPro ? "1" : "none"));
  const [note, setNote] = useState("");
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const historyRequest = useRef(0);
  const alive = useRef(true);
  const submittingRef = useRef(false);
  const wrote = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      historyRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    setDuration(isPro ? "1" : "none");
  }, [isPro]);

  const loadHistory = useCallback(async () => {
    const request = ++historyRequest.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await planHistory(person.id);
      if (request !== historyRequest.current) return;
      setEvents(data.events);
      setLoading(false);
      onPersonChange(person.id, data.person);
    } catch (error) {
      if (request !== historyRequest.current) return;
      setLoading(false);
      setLoadError(describeOpsError(error));
    }
  }, [person.id, onPersonChange]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  async function submitGrant() {
    if (submittingRef.current || !canEdit) return;
    submittingRef.current = true;
    setBusy(true);
    const input: PlanGrantInput = {
      id: person.id,
      months: monthsFor(duration),
      expectedUpdatedAt: subscription?.updatedAt ?? null,
    };
    const trimmed = note.trim();
    if (trimmed.length > 0) input.note = trimmed;
    try {
      const result = await grantPlan(input);
      if (isPlanResultSuccess(result)) {
        toast({ tone: "success", title: planResultMessage(result) });
        if (alive.current) {
          setNote("");
          setDuration("1");
        }
      } else {
        toast({ tone: "warning", title: planResultMessage(result) });
      }
    } catch (error) {
      toast({
        tone: "error",
        title: "Could not update the plan",
        description: describeOpsError(error),
      });
    } finally {
      wrote.current = true;
      await loadHistory();
      submittingRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function submitRemove() {
    if (submittingRef.current || !subscription) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const result = await removePlan({
        id: person.id,
        expectedUpdatedAt: subscription.updatedAt,
      });
      if (isPlanResultSuccess(result)) {
        toast({ tone: "success", title: planResultMessage(result) });
      } else {
        toast({ tone: "warning", title: planResultMessage(result) });
      }
    } catch (error) {
      toast({
        tone: "error",
        title: "Could not remove Pro",
        description: describeOpsError(error),
      });
    } finally {
      wrote.current = true;
      await loadHistory();
      submittingRef.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const summary = planSummary(subscription);
  const summaryLine = planHistorySummary(events);
  const extendingLine =
    isPro && subscription && subscription.currentPeriodEnd !== null
      ? duration === "none"
        ? "Removes the end date."
        : `Added after ${formatPlanDate(subscription.currentPeriodEnd)}.`
      : null;

  return (
    <>
      <Drawer
        open
        onOpenChange={(open) => {
          // Closing mid-write would leave the list with the old plan.
          if (!open && !busy) onClose(wrote.current);
        }}
        title={person.name}
        description={person.email}
        width={640}
      >
        <DrawerBody>
          <Stack gap="lg">
            <Stack gap="xs">
              <Cluster gap="sm">
                <Text small muted>
                  Plan
                </Text>
                <Badge tone={summary.plan === "Pro" ? "accent" : "neutral"}>{summary.plan}</Badge>
                {summary.detail ? (
                  <Text small muted>
                    {summary.detail}
                  </Text>
                ) : null}
              </Cluster>
              <Cluster gap="sm">
                <Text small muted>
                  Storage
                </Text>
                <Text small>{storageText(person.storage)}</Text>
              </Cluster>
            </Stack>

            {subscription && subscription.provider !== "manual" ? (
              <Text small muted>
                Managed by {subscription.provider}. Change it there.
              </Text>
            ) : null}

            {canEdit ? (
              <FormStack
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitGrant();
                }}
              >
                <FormField label="Duration" name="plan-duration">
                  <Select
                    value={duration}
                    onValueChange={setDuration}
                    options={DURATION_OPTIONS}
                    aria-label="Duration"
                    disabled={busy}
                  />
                </FormField>
                {extendingLine ? (
                  <Text small muted>
                    {extendingLine}
                  </Text>
                ) : null}
                <FormField
                  label="Reason (optional)"
                  hint="Only operators see this."
                  name="plan-note"
                >
                  <Textarea
                    aria-label="Reason (optional)"
                    rows={2}
                    maxLength={200}
                    value={note}
                    disabled={busy}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </FormField>
                <Cluster gap="sm">
                  <Button type="submit" loading={busy} disabled={busy}>
                    {isPro ? "Extend Pro" : "Give Pro"}
                  </Button>
                </Cluster>
              </FormStack>
            ) : null}

            {canRemove ? (
              <Cluster gap="sm">
                <Button variant="danger" disabled={busy} onClick={() => setConfirmingRemove(true)}>
                  Remove Pro
                </Button>
              </Cluster>
            ) : null}

            <Stack gap="sm">
              <Heading level={3}>History</Heading>
              {summaryLine ? (
                <Text small muted>
                  {summaryLine}
                </Text>
              ) : null}
              <DataTable
                aria-label="Plan history"
                rows={loading ? null : events}
                rowId={(event) => event.id}
                columns={historyColumns}
                error={loadError}
                onRetry={() => void loadHistory()}
                empty={
                  <EmptyState
                    icon="clock"
                    title="No plan changes yet"
                    description="Grants, extensions and removals appear here."
                    compact
                  />
                }
              />
            </Stack>
          </Stack>
        </DrawerBody>
      </Drawer>
      <ConfirmDialog
        open={confirmingRemove}
        onOpenChange={setConfirmingRemove}
        title={`Remove Pro from ${person.name}?`}
        description="They go back to Free. Nothing is deleted. If they use more than the Free limit, they can't upload until they free up space."
        confirmLabel="Remove Pro"
        cancelLabel="Cancel"
        tone="danger"
        onConfirm={submitRemove}
      />
    </>
  );
}
