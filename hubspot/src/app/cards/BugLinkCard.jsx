import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Flex,
  Link,
  LoadingSpinner,
  Input,
  MultiSelect,
  SearchInput,
  Select,
  TextArea,
  Tag,
  Text,
  Tile,
  ToggleGroup,
  hubspot,
  useDebounce
} from "@hubspot/ui-extensions";

const SERVICE_URL = "https://sycamore-clickup-linker.onrender.com";
const REQUEST_TIMEOUT_MS = 30000;
const PAGE_SIZE = 3;
const SEARCH_LIMIT = 100;

const ACTIONS = {
  none: "none",
  existing: "existing",
  create: "create"
};

const ACTION_OPTIONS = [
  { label: "No bug needed", value: ACTIONS.none },
  { label: "Add this ticket to an existing bug", value: ACTIONS.existing },
  { label: "Create a new bug", value: ACTIONS.create }
];

const PRIORITY_OPTIONS = [
  { label: "Not set", value: "" },
  { label: "Urgent", value: "urgent" },
  { label: "High", value: "high" },
  { label: "Normal", value: "normal" },
  { label: "Low", value: "low" }
];

hubspot.extend(({ context, actions }) => (
  <ClickUpBugCard
    ticketId={context.crm.objectId}
    userName={[context.user.firstName, context.user.lastName].filter(Boolean).join(" ").trim()}
    addAlert={actions.addAlert}
  />
));

async function callService(path, options = {}) {
  const response = await hubspot.fetch(`${SERVICE_URL}${path}`, {
    timeout: REQUEST_TIMEOUT_MS,
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error ?? `The sync service returned status ${response.status}.`);
  }

  return data;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleDateString() : "";
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function suggestedIds(attachments) {
  return attachments.filter((attachment) => attachment.suggested).map((attachment) => attachment.id);
}

async function copyAttachments({ bugId, ticketId, fileIds, placement }) {
  const copied = [];
  const failed = [];

  for (const fileId of fileIds) {
    try {
      const data = await callService(`/api/bugs/${bugId}/attachments`, { method: "POST", body: { ticketId, fileId } });
      copied.push(data.attachment.id);
    } catch (error) {
      failed.push(error.message);
    }
  }

  if (copied.length > 0) {
    try {
      await callService(`/api/bugs/${bugId}/attachments/record`, {
        method: "POST",
        body: { ticketId, attachmentIds: copied, placement }
      });
    } catch (error) {
      failed.push(`The files were attached but not listed in ClickUp: ${error.message}`);
    }
  }

  return { copied: copied.length, failed };
}

function attachmentSummary(copied) {
  if (copied === 0) return "";
  return copied === 1 ? " with 1 attachment" : ` with ${copied} attachments`;
}

const StatusTag = ({ status, isOpen }) => (
  <Tag variant={isOpen ? "info" : "success"}>{status}</Tag>
);

const LinkedBug = ({ bug, isSaving, onUnlink, onChange }) => (
  <Tile compact>
    <Flex direction="column" gap="xs">
      <Text format={{ fontWeight: "demibold" }}>Linked bug</Text>
      <Link href={{ url: bug.url, external: true }}>{bug.name}</Link>
      <Flex align="center" gap="xs" wrap>
        <StatusTag status={bug.currentStatus} isOpen={bug.isOpen} />
      </Flex>
      {!bug.stillInList && (
        <Text variant="microcopy">This bug is no longer in the ClickUp bug lists.</Text>
      )}
      <Text variant="microcopy">
        Linked by {bug.linkedBy || "unknown"} on {formatDate(bug.linkedAt)}
      </Text>
      <Flex gap="xs">
        <Button size="xs" variant="secondary" disabled={isSaving} onClick={onChange}>
          Change bug
        </Button>
        <Button size="xs" variant="transparent" disabled={isSaving} onClick={onUnlink}>
          Unlink
        </Button>
      </Flex>
    </Flex>
  </Tile>
);

const AttachmentPicker = ({ info, selected, onChange, destination }) => {
  if (info.isLoading) return <LoadingSpinner label="Checking ticket attachments" />;

  const toggle = (id, checked) =>
    onChange(checked ? [...selected, id] : selected.filter((selectedId) => selectedId !== id));

  return (
    <Flex direction="column" gap="xs">
      <Text format={{ fontWeight: "demibold" }}>Attachments</Text>
      {info.attachments.length === 0 ? (
        <Text variant="microcopy">This ticket has no attachments.</Text>
      ) : (
        info.attachments.map((attachment) => (
          <Checkbox
            key={attachment.id}
            name={`attachment-${attachment.id}`}
            checked={selected.includes(attachment.id)}
            readOnly={attachment.tooLarge}
            description={
              attachment.tooLarge
                ? `${attachment.source}, ${formatSize(attachment.size)}. Over 50 MB, attach it in ClickUp by hand.`
                : `${attachment.source}, ${formatSize(attachment.size)}, ${formatDate(attachment.createdAt)}`
            }
            onChange={(checked) => toggle(attachment.id, checked)}
          >
            {attachment.name}
          </Checkbox>
        ))
      )}
      {info.attachments.length > 0 && <Text variant="microcopy">Checked files are copied to {destination}.</Text>}
      {!info.emailAccess && (
        <Text variant="microcopy">Email attachments can't be read yet. The app needs its email permission approved.</Text>
      )}
      {info.error && <Text variant="microcopy">Couldn't check attachments: {info.error}</Text>}
    </Flex>
  );
};

const ReportForm = ({ bug, context, attachmentInfo, isSaving, onCancel, onSubmit }) => {
  const [details, setDetails] = useState("");
  const [fileIds, setFileIds] = useState([]);

  useEffect(() => setFileIds(suggestedIds(attachmentInfo.attachments)), [attachmentInfo]);

  return (
    <Tile compact>
      <Flex direction="column" gap="xs">
        <Text format={{ fontWeight: "demibold" }}>Add this ticket to "{bug.name}"</Text>
        <Text variant="microcopy">
          Bugs from older lists are copied into the current quarter. If a copy already exists, this ticket uses it.
        </Text>
        <TextArea
          label="What did the school report?"
          name="reportDetails"
          placeholder="What they saw, where, and anything QA needs to replicate it."
          value={details}
          onInput={setDetails}
          rows={4}
          required
        />
        <Text variant="microcopy">
          {context.school ? `Posted to the bug's activity as a report from ${context.school}, ` : "Posted to the bug's activity "}
          with a link back to this ticket.
        </Text>
        <AttachmentPicker
          info={attachmentInfo}
          selected={fileIds}
          onChange={setFileIds}
          destination="the bug, with links in the report"
        />
        <Flex gap="xs">
          <Button
            size="xs"
            variant="primary"
            disabled={isSaving || !details.trim()}
            onClick={() => onSubmit({ bug, details, fileIds })}
          >
            Add report and link
          </Button>
          <Button size="xs" variant="secondary" disabled={isSaving} onClick={onCancel}>
            Cancel
          </Button>
        </Flex>
      </Flex>
    </Tile>
  );
};

const BugResult = ({ bug, linkedBugId, isSaving, onPick }) => {
  const isLinked = bug.id === linkedBugId;

  return (
    <Tile compact>
      <Flex direction="column" gap="xs">
        <Link href={{ url: bug.url, external: true }}>{bug.name}</Link>
        <Flex justify="between" align="center" gap="xs">
          <StatusTag status={bug.status} isOpen={bug.isOpen} />
          <Button
            size="xs"
            variant={isLinked ? "secondary" : "primary"}
            disabled={isLinked || isSaving}
            onClick={() => onPick(bug)}
          >
            {isLinked ? "Linked" : "Select"}
          </Button>
        </Flex>
      </Flex>
    </Tile>
  );
};

const CreateBugForm = ({ context, tagOptions, attachmentInfo, isSaving, onCancel, onCreate }) => {
  const [name, setName] = useState(context.subject ?? "");
  const [describe, setDescribe] = useState("");
  const [expected, setExpected] = useState("");
  const [steps, setSteps] = useState("");
  const [priority, setPriority] = useState("");
  const [tags, setTags] = useState([]);
  const [fileIds, setFileIds] = useState([]);

  useEffect(() => setFileIds(suggestedIds(attachmentInfo.attachments)), [attachmentInfo]);

  return (
    <Tile compact>
      <Flex direction="column" gap="xs">
        <Text format={{ fontWeight: "demibold" }}>New bug</Text>
        <Input label="Bug name" name="newBugName" placeholder="Short summary of the problem" value={name} onInput={setName} />
        <Select label="Priority" name="newBugPriority" value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} />
        {tagOptions.length > 0 && (
          <MultiSelect
            label="Tags"
            name="newBugTags"
            placeholder="Which area is affected?"
            value={tags}
            options={tagOptions}
            onChange={setTags}
          />
        )}
        <TextArea
          label="Describe the issue"
          name="newBugDescribe"
          placeholder="Details matter. Context is helpful. Screenshots and videos are great."
          value={describe}
          onInput={setDescribe}
          rows={4}
        />
        <TextArea
          label="Expected behavior"
          name="newBugExpected"
          placeholder="What should happen instead"
          value={expected}
          onInput={setExpected}
          rows={2}
        />
        <TextArea
          label="Steps to replicate"
          name="newBugSteps"
          placeholder="What steps are necessary to replicate this issue? Don't assume."
          value={steps}
          onInput={setSteps}
          rows={3}
        />
        <AttachmentPicker
          info={attachmentInfo}
          selected={fileIds}
          onChange={setFileIds}
          destination="the bug and shown in its description"
        />
        <Flex gap="xs">
          <Button
            size="xs"
            variant="primary"
            disabled={isSaving || !name.trim()}
            onClick={() => onCreate({ name, describe, expected, steps, priority, tags, fileIds })}
          >
            Create and link
          </Button>
          <Button size="xs" variant="secondary" disabled={isSaving} onClick={onCancel}>
            Cancel
          </Button>
        </Flex>
        <Text variant="microcopy">
          {context.school
            ? `Filed for ${context.school} with a link to this ticket.`
            : "The bug is added to the current ClickUp bug list and linked to this ticket."}
        </Text>
      </Flex>
    </Tile>
  );
};

const ClickUpBugCard = ({ ticketId, userName, addAlert }) => {
  const [linkedBug, setLinkedBug] = useState(null);
  const [isLoadingLink, setIsLoadingLink] = useState(true);
  const [isChanging, setIsChanging] = useState(false);
  const [action, setAction] = useState(ACTIONS.none);
  const [searchText, setSearchText] = useState("");
  const [status, setStatus] = useState("open");
  const [results, setResults] = useState({ bugs: [], total: 0, statuses: [], tags: [], createListName: "" });
  const [isSearching, setIsSearching] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [pickedBug, setPickedBug] = useState(null);
  const [bugContext, setBugContext] = useState({});
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [errorMessage, setErrorMessage] = useState("");
  const [attachmentInfo, setAttachmentInfo] = useState({ attachments: [], emailAccess: true, isLoading: true });
  const debouncedSearchText = useDebounce(searchText, 300);

  useEffect(() => {
    callService(`/api/tickets/${ticketId}/bug-context`)
      .then(setBugContext)
      .catch(() => setBugContext({}));
  }, [ticketId]);

  useEffect(() => {
    callService(`/api/tickets/${ticketId}/attachments`)
      .then((data) => setAttachmentInfo({ ...data, isLoading: false }))
      .catch((error) => setAttachmentInfo({ attachments: [], emailAccess: true, isLoading: false, error: error.message }));
  }, [ticketId]);

  useEffect(() => {
    setIsLoadingLink(true);

    callService(`/api/tickets/${ticketId}/linked-bug`)
      .then((data) => setLinkedBug(data.linkedBug))
      .catch((error) => setErrorMessage(error.message))
      .finally(() => setIsLoadingLink(false));
  }, [ticketId]);

  useEffect(() => {
    let isCurrent = true;
    const params = new URLSearchParams({
      query: debouncedSearchText,
      status,
      limit: String(SEARCH_LIMIT)
    });

    if (refreshCount > 0) {
      params.set("refresh", "true");
    }

    setIsSearching(true);
    setVisibleCount(PAGE_SIZE);

    callService(`/api/bugs?${params}`)
      .then((data) => isCurrent && setResults(data))
      .catch((error) => isCurrent && setErrorMessage(error.message))
      .finally(() => isCurrent && setIsSearching(false));

    return () => {
      isCurrent = false;
    };
  }, [debouncedSearchText, status, refreshCount]);

  const saveLink = useCallback(
    async (request, successMessage) => {
      setIsSaving(true);
      setErrorMessage("");

      try {
        const data = await request();
        setLinkedBug(data.linkedBug);
        setPickedBug(null);
        setIsChanging(false);
        setAction(ACTIONS.none);
        const copied = data.attachments?.copied ?? 0;
        const message = typeof successMessage === "function" ? successMessage(attachmentSummary(copied)) : successMessage;
        addAlert({ type: "success", message });

        if (data.attachments?.failed.length > 0) {
          addAlert({ type: "warning", message: `Some attachments weren't copied: ${data.attachments.failed.join(" ")}` });
        }
      } catch (error) {
        setErrorMessage(error.message);
      } finally {
        setIsSaving(false);
      }
    },
    [addAlert]
  );

  const handleReport = ({ bug, details, fileIds }) =>
    saveLink(async () => {
      const linked = await callService(`/api/tickets/${ticketId}/linked-bug`, {
        method: "PUT",
        body: { bugId: bug.id, details, userName }
      });

      const attachments = await copyAttachments({ bugId: linked.linkedBug.id, ticketId, fileIds, placement: "comment" });
      return { ...linked, attachments };
    }, (withAttachments) => `Added this ticket's report to "${bug.name}"${withAttachments}`);

  const handleCreate = ({ name, describe, expected, steps, priority, tags, fileIds }) =>
    saveLink(async () => {
      const created = await callService(`/api/bugs`, {
        method: "POST",
        body: { name, describe, expected, steps, priority, tags, ticketId, userName }
      });

      const linked = await callService(`/api/tickets/${ticketId}/linked-bug`, {
        method: "PUT",
        body: { bugId: created.bug.id, justCreated: true, userName }
      });

      const attachments = await copyAttachments({ bugId: created.bug.id, ticketId, fileIds, placement: "description" });
      setRefreshCount((count) => count + 1);
      return { ...linked, attachments };
    }, (withAttachments) => `Created and linked "${name.trim()}"${withAttachments}`);

  const handleUnlink = () =>
    saveLink(
      () => callService(`/api/tickets/${ticketId}/linked-bug`, { method: "DELETE" }),
      "Unlinked the bug"
    );

  const visibleBugs = results.bugs.slice(0, visibleCount);
  const hasMoreToShow = visibleBugs.length < results.bugs.length;
  const hasMoreThanFetched = !hasMoreToShow && results.total > results.bugs.length;
  const showChooser = !isLoadingLink && (!linkedBug || isChanging);
  const tagOptions = (results.tags ?? []).map((tag) => ({ label: tag, value: tag }));

  const statusOptions = [
    { label: "Open bugs", value: "open" },
    { label: "All statuses", value: "all" },
    ...results.statuses.map((name) => ({ label: name, value: name }))
  ];

  return (
    <Flex direction="column" gap="small">
      {errorMessage && (
        <Alert title="Something went wrong" variant="error">
          {errorMessage}
        </Alert>
      )}

      {isLoadingLink ? (
        <LoadingSpinner label="Loading linked bug" />
      ) : linkedBug ? (
        <LinkedBug bug={linkedBug} isSaving={isSaving} onUnlink={handleUnlink} onChange={() => setIsChanging(true)} />
      ) : null}

      {showChooser && (
        <ToggleGroup
          name="bugAction"
          label={linkedBug ? "Change the linked bug" : "Does this ticket need a bug?"}
          toggleType="radioButtonList"
          options={ACTION_OPTIONS}
          value={action}
          onChange={(value) => {
            setAction(value);
            setPickedBug(null);
          }}
        />
      )}

      {showChooser && action === ACTIONS.none && !linkedBug && (
        <Text variant="microcopy">Most tickets need no bug. Pick an option only when QA or dev should look at it.</Text>
      )}

      {showChooser && action === ACTIONS.existing && (
        <Flex direction="column" gap="xs">
          <Divider />
          {pickedBug ? (
            <ReportForm
              bug={pickedBug}
              context={bugContext}
              attachmentInfo={attachmentInfo}
              isSaving={isSaving}
              onCancel={() => setPickedBug(null)}
              onSubmit={handleReport}
            />
          ) : (
            <>
              <SearchInput
                label="Search bugs"
                name="bugSearch"
                placeholder="Bug name or ID"
                value={searchText}
                onInput={setSearchText}
              />
              <Select label="Status" name="bugStatus" value={status} options={statusOptions} onChange={setStatus} />
              {isSearching ? (
                <LoadingSpinner label="Searching bugs" />
              ) : results.bugs.length === 0 ? (
                <Text variant="microcopy">No bugs match. Try a different search or status.</Text>
              ) : (
                <Flex direction="column" gap="xs">
                  {visibleBugs.map((bug) => (
                    <BugResult
                      key={bug.id}
                      bug={bug}
                      linkedBugId={linkedBug?.id}
                      isSaving={isSaving}
                      onPick={setPickedBug}
                    />
                  ))}
                  <Text variant="microcopy">
                    Showing {visibleBugs.length} of {results.total}
                    {hasMoreThanFetched ? ". Narrow your search to see more." : ""}
                  </Text>
                  {hasMoreToShow && (
                    <Button size="xs" variant="secondary" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                      Load more
                    </Button>
                  )}
                </Flex>
              )}
              <Button size="xs" variant="transparent" onClick={() => setRefreshCount((count) => count + 1)}>
                Refresh from ClickUp
              </Button>
            </>
          )}
        </Flex>
      )}

      {showChooser && action === ACTIONS.create && (
        <Flex direction="column" gap="xs">
          <Divider />
          <CreateBugForm
            context={bugContext}
            tagOptions={tagOptions}
            attachmentInfo={attachmentInfo}
            isSaving={isSaving}
            onCancel={() => setAction(ACTIONS.none)}
            onCreate={handleCreate}
          />
          {results.createListName && (
            <Text variant="microcopy">Files into {results.createListName}.</Text>
          )}
        </Flex>
      )}

      {showChooser && linkedBug && (
        <Button size="xs" variant="transparent" disabled={isSaving} onClick={() => setIsChanging(false)}>
          Keep the current bug
        </Button>
      )}
    </Flex>
  );
};
