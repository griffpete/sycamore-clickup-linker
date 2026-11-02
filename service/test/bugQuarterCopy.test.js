import assert from "node:assert/strict";
import { test } from "node:test";
import { CUSTOM_FIELD_IDS } from "../src/bugTemplate.js";

Object.assign(process.env, {
  PUBLIC_BASE_URL: "https://example.test",
  HUBSPOT_CLIENT_SECRET: "test",
  HUBSPOT_ACCESS_TOKEN: "test",
  CLICKUP_API_TOKEN: "test",
  CLICKUP_WORKSPACE_ID: "test",
  CLICKUP_CREATE_LIST_ID: "current",
  CLICKUP_SEARCH_LIST_IDS: "old"
});

const { ensureCurrentQuarterBug, buildQuarterCopy } = await import("../src/bugQuarterCopy.js");
const { getBugLists } = await import("../src/bugLists.js");
const { getBugData } = await import("../src/bugCache.js");
const { linkTicketToBug } = await import("../src/bugLink.js");
const { config } = await import("../src/config.js");

function task(id, listId, overrides = {}) {
  return {
    id, name: "Login bug", list: { id: listId }, url: `https://app.clickup.com/t/${id}`,
    status: { status: "reported", type: "open" }, date_updated: "1",
    markdown_description: "### Reproduction\nLogin fails.",
    priority: { id: "2" }, tags: [{ name: "bug" }, { name: "campus" }, { name: "old-tag" }],
    custom_fields: [{ id: CUSTOM_FIELD_IDS.note, value: "Original QA notes" }],
    ...overrides
  };
}

async function mockApis(t, { tasks = [task("original", "old")], failCreate = false, failComment = false, listId = "current" } = {}) {
  const calls = [];
  const records = new Map(tasks.map((record) => [record.id, structuredClone(record)]));
  config.clickupCreateListId = listId;
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, method, body, params: parsed.searchParams });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (path === "/api/v2/team/test/space") return reply({ spaces: [] });
    if (/^\/api\/v2\/list\/[^/]+$/.test(path)) return reply({ name: "Bugs", statuses: [] });
    const listMatch = path.match(/^\/api\/v2\/list\/([^/]+)\/task$/);
    if (listMatch) {
      if (method === "GET") {
        const matching = [...records.values()].filter((record) => record.list.id === listMatch[1]);
        const offset = Number(parsed.searchParams.get("page")) * 100;
        return reply({ tasks: matching.slice(offset, offset + 100), last_page: offset + 100 >= matching.length });
      }
      if (failCreate) return reply({ error: "creation failed" }, 500);
      const copy = task(`copy-${records.size}`, listMatch[1], {
        ...body,
        description: body.markdown_content,
        markdown_description: body.markdown_content.replace(/https:\/\/app\.clickup\.com\/t\/[a-zA-Z0-9_-]+/g, "[$&]($&)"),
        custom_fields: [{ id: CUSTOM_FIELD_IDS.note }, ...body.custom_fields]
          .filter((field, index, fields) => fields.findLastIndex((item) => item.id === field.id) === index)
      });
      records.set(copy.id, copy);
      return reply(copy);
    }
    const taskMatch = path.match(/^\/api\/v2\/task\/([^/]+)$/);
    if (taskMatch) return reply(records.get(taskMatch[1]) ?? {}, records.has(taskMatch[1]) ? 200 : 404);
    const fieldMatch = path.match(/^\/api\/v2\/task\/([^/]+)\/field\/([^/]+)$/);
    if (fieldMatch) {
      records.get(fieldMatch[1]).custom_fields.find((field) => field.id === fieldMatch[2]).value = body.value;
      return reply({});
    }
    if (path.endsWith("/comment")) return reply({}, failComment ? 500 : 200);
    if (path.includes("/objects/tickets/")) return reply({ properties: { hs_primary_company_name: "School" } });
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  await getBugLists({ forceRefresh: true });
  return { calls, records };
}

const creates = (calls) => calls.filter(({ method, path }) => method === "POST" && /\/list\/.*\/task$/.test(path));

const link = { bugId: "original", ticketId: "ticket", portalId: "portal", userName: "Agent 06", userEmail: "agent@example.test", details: "School report" };

test("copy payload preserves core bug details and source reference without old workflow state", () => {
  const payload = buildQuarterCopy(task("original", "old", { assignees: [{ id: 99 }], status: { status: "old status" } }), { tags: ["campus"] });
  assert.equal(payload.name, "Login bug");
  assert.match(payload.markdown_content, /### Reproduction\nLogin fails\./);
  assert.match(payload.markdown_content, /Original bug: https:\/\/app.clickup.com\/t\/original$/);
  assert.equal(payload.priority, 2);
  assert.deepEqual(payload.tags, ["bug", "campus"]);
  assert.equal(payload.custom_fields[0].value, "Original QA notes");
  assert.equal(payload.status, undefined);
  assert.equal(payload.assignees, undefined);
});

test("current-quarter bugs are linked directly without creating or scanning for a copy", async (t) => {
  const { calls } = await mockApis(t, { tasks: [task("current-bug", "current")] });
  const result = await ensureCurrentQuarterBug({ id: "current-bug", listId: "old" });
  assert.equal(result.id, "current-bug");
  assert.equal(creates(calls).length, 0);
  assert.equal(calls.filter(({ path }) => path.endsWith("/task")).length, 0);
});

test("repeated and concurrent links reuse one persisted copy", async (t) => {
  const { calls, records } = await mockApis(t);
  const results = await Promise.all([ensureCurrentQuarterBug({ id: "original" }), ensureCurrentQuarterBug({ id: "original" })]);
  assert.equal(results[0].id, results[1].id);
  const again = await ensureCurrentQuarterBug({ id: "original" });
  assert.equal(again.id, results[0].id);
  assert.equal(creates(calls).length, 1);
  assert.match(records.get(again.id).markdown_description, /Original bug:/);
  assert.deepEqual(records.get("original"), task("original", "old"));
});

test("a persisted closed copy is reused, including when selecting a previous-quarter copy", async (t) => {
  const sourceLine = "Original bug: https://app.clickup.com/t/original";
  const { calls } = await mockApis(t, { tasks: [
    task("original", "old"), task("previous-copy", "old", { markdown_description: sourceLine }),
    task("existing", "current", { markdown_description: sourceLine, status: { status: "complete", type: "closed" } })
  ] });
  const result = await ensureCurrentQuarterBug({ id: "previous-copy" });
  assert.equal(result.id, "existing");
  assert.equal(result.isOpen, false);
  assert.equal(creates(calls).length, 0);
  const lookup = calls.find(({ path }) => path === "/api/v2/list/current/task");
  assert.equal(lookup.params.get("include_closed"), "true");
  assert.equal(lookup.params.get("include_markdown_description"), "true");
});

test("a new quarter gets its own copy with the same original identity", async (t) => {
  const { calls } = await mockApis(t, { listId: "next-quarter", tasks: [
    task("original", "old"), task("previous-copy", "current", { markdown_description: "Original bug: https://app.clickup.com/t/original" })
  ] });
  const result = await ensureCurrentQuarterBug({ id: "previous-copy" });
  assert.equal(result.listId, "next-quarter");
  assert.match(creates(calls)[0].body.markdown_content, /\/t\/original$/);
});

test("the report, agent attribution and HubSpot ticket all target the copy", async (t) => {
  const { calls, records } = await mockApis(t);
  await getBugData({ forceRefresh: true });
  const result = await linkTicketToBug(link);
  assert.notEqual(result.id, "original");
  const comment = calls.find(({ path }) => path === `/api/v2/task/${result.id}/comment`);
  assert.match(comment.body.comment_text, /Filed by: Agent 06/);
  assert.match(comment.body.comment_text, /School report/);
  assert.match(records.get(result.id).custom_fields.find(({ id }) => id === CUSTOM_FIELD_IDS.note).value, /Original QA notes\nFiled from HubSpot by Agent 06/);
  const ticketWrite = calls.find(({ method }) => method === "PATCH");
  assert.equal(ticketWrite.body.properties.clickup_bug_id, result.id);
  assert.equal(ticketWrite.body.properties.clickup_bug_url, result.url);
  assert.equal(calls.filter(({ method, path }) => method === "POST" && path.startsWith("/api/v2/task/original/")).length, 0);
});

test("invalid reports cause no copy or other network writes", async (t) => {
  const { calls } = await mockApis(t);
  await assert.rejects(linkTicketToBug({ ...link, details: " " }), { status: 400 });
  await assert.rejects(linkTicketToBug({ ...link, details: "x".repeat(5001) }), { status: 400 });
  assert.equal(calls.filter(({ method }) => method !== "GET").length, 0);
});

test("failed copies do not update the report or HubSpot link and can be retried", async (t) => {
  const { calls } = await mockApis(t, { failCreate: true });
  await getBugData({ forceRefresh: true });
  await assert.rejects(linkTicketToBug(link), /creation failed/);
  assert.equal(calls.filter(({ method }) => method === "PATCH").length, 0);
  assert.equal(calls.filter(({ path }) => path.endsWith("/comment")).length, 0);
  t.mock.restoreAll();
  const retry = await mockApis(t);
  const result = await ensureCurrentQuarterBug({ id: "original" });
  assert.notEqual(result.id, "original");
  assert.equal(creates(retry.calls).length, 1);
});

test("failed report after copy creation leaves a reusable copy and no HubSpot link", async (t) => {
  const { calls } = await mockApis(t, { failComment: true });
  await getBugData({ forceRefresh: true });
  await assert.rejects(linkTicketToBug(link), /status 500/);
  const result = await ensureCurrentQuarterBug({ id: "original" });
  assert.notEqual(result.id, "original");
  assert.equal(creates(calls).length, 1);
  assert.equal(calls.filter(({ method }) => method === "PATCH").length, 0);
});


test("copy lookup searches later pages and does not match unrelated bugs with the same title", async (t) => {
  const { calls } = await mockApis(t, { tasks: [
    task("original", "old"),
    ...Array.from({ length: 100 }, (_, index) => task(`unrelated-${index}`, "current")),
    task("persisted-copy", "current", { markdown_description: "Original bug: https://app.clickup.com/t/original" })
  ] });
  const result = await ensureCurrentQuarterBug({ id: "original" });
  assert.equal(result.id, "persisted-copy");
  assert.equal(creates(calls).length, 0);
  assert.equal(calls.filter(({ path }) => path === "/api/v2/list/current/task").length, 2);
});

test("a deleted source cannot create a copy", async (t) => {
  const { calls } = await mockApis(t, { tasks: [] });
  await assert.rejects(ensureCurrentQuarterBug({ id: "original" }), { status: 404 });
  assert.equal(creates(calls).length, 0);
});

test("ClickUp's auto-linked Markdown source reference reuses an existing copy", async (t) => {
  const markdown = "### Smoke test\nSynthetic copy.\n\nOriginal bug: [https://app.clickup.com/t/original](https://app.clickup.com/t/original)";
  const { calls } = await mockApis(t, { tasks: [
    task("original", "old"),
    task("previous-copy", "old", { markdown_description: markdown }),
    task("existing", "current", { markdown_description: markdown })
  ] });
  const result = await ensureCurrentQuarterBug({ id: "previous-copy" });
  assert.equal(result.id, "existing");
  assert.equal(creates(calls).length, 0);
  const payload = buildQuarterCopy(task("previous-copy", "old", { markdown_description: markdown }), { tags: [] });
  assert.equal(payload.markdown_content, markdown);
});
