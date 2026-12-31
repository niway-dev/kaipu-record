import { useCallback, useEffect, useRef, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Cluster,
  ConfirmDialog,
  DataTable,
  EmptyState,
  FilterBar,
  FilterField,
  FormField,
  Heading,
  Input,
  Padded,
  PanelContent,
  SectionHeader,
  Stack,
  Text,
  Textarea,
  UserCell,
  useToast,
} from "niway-admin-kit/ui";
import type { DataTableColumn } from "niway-admin-kit/ui";
import {
  MAX_INVITES,
  addInvites,
  blockPerson,
  cancelInvite as cancelInviteRequest,
  describeOpsError,
  formatDate,
  inviteResultText,
  listInvites,
  listPeople,
  parseAddresses,
  planSummary,
  storageText,
  unblockPerson,
  updatePersonInList,
} from "./people-api";
import type { Invite, InviteList, InviteOutcome, Person } from "./people-api";
import { PlanDrawer } from "./plan-drawer";

const inviteColumns: DataTableColumn<Invite>[] = [
  { id: "email", header: "Email", mono: true },
  { id: "invitedAt", header: "Invited", cell: (row) => formatDate(row.invitedAt) },
];

const peopleColumns: DataTableColumn<Person>[] = [
  {
    id: "name",
    header: "Account",
    cell: (row) => <UserCell name={row.name} email={row.email} />,
  },
  { id: "createdAt", header: "Created", cell: (row) => formatDate(row.createdAt) },
  {
    id: "plan",
    header: "Plan",
    cell: (row) => {
      const summary = planSummary(row.subscription);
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
    },
  },
  {
    id: "storage",
    header: "Storage",
    cell: (row) => <Text small>{storageText(row.storage)}</Text>,
  },
  {
    id: "blocked",
    header: "Status",
    cell: (row) => (
      <Badge tone={row.blocked ? "danger" : "positive"} dot>
        {row.blocked ? "Blocked" : "Active"}
      </Badge>
    ),
  },
];

type PendingChange = { person: Person; action: "block" | "unblock" };

export function PeopleSection() {
  const toast = useToast();

  const [inviteData, setInviteData] = useState<InviteList | null>(null);
  const [invitesLoading, setInvitesLoading] = useState(true);
  const [invitesError, setInvitesError] = useState<string | null>(null);
  const invitesRequest = useRef(0);

  const [draft, setDraft] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<InviteOutcome[]>([]);
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(() => new Set());
  const cancellingRef = useRef(new Set<string>());
  const inviteRequest = useRef(0);

  const [query, setQuery] = useState("");
  const [peopleVersion, setPeopleVersion] = useState(0);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const peopleRequest = useRef(0);

  const [pending, setPending] = useState<PendingChange | null>(null);
  const [planPerson, setPlanPerson] = useState<Person | null>(null);

  const handlePersonChange = useCallback((id: string, next: Person | null) => {
    setPeople((current) => updatePersonInList(current, id, next));
    setPlanPerson((current) => (current && current.id === id ? next : current));
  }, []);

  const loadInvites = useCallback(() => {
    const request = ++invitesRequest.current;
    setInvitesLoading(true);
    setInvitesError(null);
    listInvites().then(
      (data) => {
        if (request !== invitesRequest.current) return;
        setInviteData(data);
        setInvitesLoading(false);
      },
      (error) => {
        if (request !== invitesRequest.current) return;
        setInvitesError(describeOpsError(error));
        setInvitesLoading(false);
      },
    );
  }, []);

  useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  useEffect(() => {
    return () => {
      invitesRequest.current += 1;
      inviteRequest.current += 1;
      peopleRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    const request = ++peopleRequest.current;
    const trimmed = query.trim();
    setPeopleError(null);
    setPeople(null);
    setNextCursor(null);
    setLoadingMore(false);
    if (trimmed.length === 1) {
      setPeople([]);
      return;
    }
    const timer = setTimeout(
      () => {
        listPeople(trimmed ? { query: trimmed } : {}).then(
          (page) => {
            if (request !== peopleRequest.current) return;
            setPeople(page.people);
            setNextCursor(page.nextCursor);
          },
          (error) => {
            if (request !== peopleRequest.current) return;
            setPeopleError(describeOpsError(error));
          },
        );
      },
      trimmed ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [query, peopleVersion]);

  async function submitInvites() {
    const entries = parseAddresses(draft);
    if (entries.length === 0) {
      setInviteError("Enter at least one email address.");
      return;
    }
    const valid = entries.filter((entry) => entry.valid).map((entry) => entry.email);
    const invalid: InviteOutcome[] = entries
      .filter((entry) => !entry.valid)
      .map((entry) => ({ email: entry.email, result: "invalid" }));
    if (valid.length > MAX_INVITES) {
      setInviteError(`Invite up to ${MAX_INVITES} addresses at a time.`);
      return;
    }
    setInviteError(null);
    if (valid.length === 0) {
      setOutcomes(invalid);
      return;
    }
    const request = ++inviteRequest.current;
    setInviting(true);
    try {
      const result = await addInvites(valid);
      if (request !== inviteRequest.current) return;
      setOutcomes([...invalid, ...result.results]);
      if (invalid.length === 0) setDraft("");
      loadInvites();
    } catch (error) {
      if (request !== inviteRequest.current) return;
      setInviteError(describeOpsError(error));
    } finally {
      if (request === inviteRequest.current) setInviting(false);
    }
  }

  function markCancelling(email: string, active: boolean) {
    const next = new Set(cancellingRef.current);
    if (active) next.add(email);
    else next.delete(email);
    cancellingRef.current = next;
    setCancelling(next);
  }

  async function cancelInvitation(email: string) {
    if (cancellingRef.current.has(email)) return;
    markCancelling(email, true);
    try {
      const result = await cancelInviteRequest(email);
      if (!result.cancelled) {
        toast({ tone: "warning", title: "That invitation is already gone." });
      } else {
        toast({ tone: "success", title: "Invitation cancelled." });
      }
      loadInvites();
    } catch (error) {
      toast({
        tone: "error",
        title: "Could not cancel the invitation",
        description: describeOpsError(error),
      });
    } finally {
      markCancelling(email, false);
    }
  }

  async function copySignUpLink() {
    if (!inviteData) return;
    try {
      await navigator.clipboard.writeText(inviteData.signUpUrl);
      toast({ tone: "success", title: "Sign-up link copied." });
    } catch {
      toast({
        tone: "error",
        title: "Could not copy the sign-up link",
        description: "Select the link and copy it yourself.",
      });
    }
  }

  async function loadMorePeople() {
    if (!nextCursor || loadingMore) return;
    const request = peopleRequest.current;
    const trimmed = query.trim();
    setLoadingMore(true);
    try {
      const page = await listPeople({
        cursor: nextCursor,
        ...(trimmed ? { query: trimmed } : {}),
      });
      if (request !== peopleRequest.current) return;
      setPeople((current) => [...(current ?? []), ...page.people]);
      setNextCursor(page.nextCursor);
    } catch (error) {
      if (request !== peopleRequest.current) return;
      toast({
        tone: "error",
        title: "Could not load more accounts",
        description: describeOpsError(error),
      });
    } finally {
      if (request === peopleRequest.current) setLoadingMore(false);
    }
  }

  async function confirmAccessChange() {
    if (!pending) return;
    const { person, action } = pending;
    let result: { found: boolean } | null = null;
    let failure: string | null = null;
    try {
      result = action === "block" ? await blockPerson(person.id) : await unblockPerson(person.id);
    } catch (error) {
      failure = describeOpsError(error);
    } finally {
      setPeopleVersion((version) => version + 1);
    }
    if (failure) throw new Error(failure);
    if (!result?.found) throw new Error("That account no longer exists.");
    toast({
      tone: "success",
      title:
        action === "block" ? `${person.name} is blocked.` : `${person.name} can sign in again.`,
    });
  }

  const queryLength = query.trim().length;
  const searchTruncated =
    queryLength >= 2 && nextCursor === null && people !== null && people.length === 10;

  return (
    <PanelContent>
      <SectionHeader title="People" meta="Invite addresses and manage who can sign in." />
      <Stack gap="xl">
        <Stack gap="sm">
          <Heading level={2}>Invitations</Heading>
          {inviteData?.mode === "open" ? (
            <Text>
              This server is open: anyone can create an account, so invitations are not needed.
            </Text>
          ) : null}
          <Card>
            <Padded>
              <Stack gap="md">
                <Text muted small>
                  No email is sent. Copy the sign-up link and send it to the person yourself.
                </Text>
                {inviteData ? (
                  <Cluster gap="sm">
                    <Button
                      variant="secondary"
                      iconLeft="copy"
                      onClick={() => void copySignUpLink()}
                    >
                      Copy sign-up link
                    </Button>
                    <Text small mono>
                      {inviteData.signUpUrl}
                    </Text>
                  </Cluster>
                ) : null}
                <FormField
                  label="Invite addresses"
                  hint="One or more email addresses, separated by commas or new lines."
                  name="invite-emails"
                >
                  <Textarea
                    rows={3}
                    mono
                    aria-label="Invite addresses"
                    placeholder="ana@example.com"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                </FormField>
                <Cluster gap="sm">
                  <Button loading={inviting} onClick={() => void submitInvites()}>
                    Invite
                  </Button>
                </Cluster>
                {inviteError ? (
                  <Text tone="danger" role="alert">
                    {inviteError}
                  </Text>
                ) : null}
                {outcomes.length > 0 ? (
                  <Stack gap="xs" aria-label="Invitation results">
                    {outcomes.map((outcome) => (
                      <Cluster key={outcome.email} gap="sm" justify="between">
                        <Text small mono>
                          {outcome.email}
                        </Text>
                        <Text small muted>
                          {inviteResultText(outcome.result)}
                        </Text>
                      </Cluster>
                    ))}
                  </Stack>
                ) : null}
              </Stack>
            </Padded>
          </Card>
          <DataTable
            aria-label="Pending invitations"
            rows={invitesLoading ? null : (inviteData?.invites ?? [])}
            rowId={(row) => row.email}
            columns={inviteColumns}
            error={invitesError}
            onRetry={loadInvites}
            empty={
              <EmptyState
                icon="mail"
                title="No pending invitations"
                description="Invited addresses appear here until they create an account."
                compact
              />
            }
            rowActions={(row) => (
              <Button
                size="sm"
                variant="secondary"
                loading={cancelling.has(row.email)}
                onClick={() => void cancelInvitation(row.email)}
              >
                Cancel
              </Button>
            )}
          />
        </Stack>

        <Stack gap="sm">
          <Heading level={2}>Accounts</Heading>
          <FilterBar>
            <FilterField width={320}>
              <Input
                iconLeft="search"
                aria-label="Search accounts"
                placeholder="Search by name or email"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </FilterField>
          </FilterBar>
          {searchTruncated ? (
            <Text muted small>
              Showing the first 10 matches. Refine your search.
            </Text>
          ) : null}
          <DataTable
            aria-label="Accounts"
            rows={people}
            columns={peopleColumns}
            error={peopleError}
            onRetry={() => setPeopleVersion((version) => version + 1)}
            empty={
              <EmptyState
                icon="users"
                title={
                  queryLength === 1
                    ? "Type at least 2 characters to search"
                    : queryLength > 1
                      ? "No accounts found"
                      : "No accounts yet"
                }
                description={
                  queryLength === 1
                    ? "Search accounts by name or email."
                    : queryLength > 1
                      ? "Try another name or email."
                      : "People appear here after they create an account."
                }
                compact
              />
            }
            rowActions={(row) => (
              <Cluster gap="sm">
                <Button size="sm" variant="secondary" onClick={() => setPlanPerson(row)}>
                  Plan
                </Button>
                <Button
                  size="sm"
                  variant={row.blocked ? "secondary" : "danger"}
                  onClick={() =>
                    setPending({ person: row, action: row.blocked ? "unblock" : "block" })
                  }
                >
                  {row.blocked ? "Unblock" : "Block"}
                </Button>
              </Cluster>
            )}
            footer={
              nextCursor ? (
                <Button
                  variant="secondary"
                  loading={loadingMore}
                  onClick={() => void loadMorePeople()}
                >
                  Load more
                </Button>
              ) : undefined
            }
          />
        </Stack>
      </Stack>

      {planPerson ? (
        <PlanDrawer
          key={planPerson.id}
          person={planPerson}
          onClose={() => setPlanPerson(null)}
          onPersonChange={handlePersonChange}
        />
      ) : null}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={
          pending
            ? `${pending.action === "block" ? "Block" : "Unblock"} ${pending.person.name}?`
            : ""
        }
        description={
          pending?.action === "block"
            ? `${pending.person.name} will be signed out and can't sign in again. Their videos are kept.`
            : pending
              ? `${pending.person.name} will be able to sign in again.`
              : ""
        }
        confirmLabel={pending?.action === "unblock" ? "Unblock" : "Block"}
        cancelLabel="Cancel"
        tone={pending?.action === "block" ? "danger" : "default"}
        onConfirm={confirmAccessChange}
      />
    </PanelContent>
  );
}
