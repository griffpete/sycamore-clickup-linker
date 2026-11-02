import assert from "node:assert/strict";
import { test } from "node:test";
import { getAgentIdentity } from "../src/agentIdentity.js";
import { buildCustomFields, CUSTOM_FIELD_IDS } from "../src/bugTemplate.js";

Object.assign(process.env, {
  PUBLIC_BASE_URL: "https://example.test",
  HUBSPOT_CLIENT_SECRET: "test",
  HUBSPOT_ACCESS_TOKEN: "test",
  CLICKUP_API_TOKEN: "test",
  CLICKUP_WORKSPACE_ID: "test",
  CLICKUP_CREATE_LIST_ID: "test-list",
  CLICKUP_SEARCH_LIST_IDS: "test-list"
});

const { addReportToBug } = await import("../src/bugReport.js");
const { createBug } = await import("../src/bugCreate.js");

function mockApis(t, { note = "Existing QA notes", fieldMissing = false, failField = false, failComment = false } = {}) {
  const calls = [];
  let fields = fieldMissing ? [] : [{ id: CUSTOM_FIELD_IDS.note, value: note }];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const path = new URL(url).pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, method: options.method ?? "GET", body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (path.includes("/objects/tickets/")) {
      return reply({ properties: { hs_primary_company_name: "Test School", hs_all_associated_contact_emails: "reporter@example.test" } });
    }
    if (path === "/api/v2/team/test/space") return reply({ spaces: [] });
    if (path === "/api/v2/list/test-list") return reply({ name: "Bugs", statuses: [] });
    if (path === "/api/v2/list/test-list/task") {
      if (options.method !== "POST") return reply({ tasks: [], last_page: true });
      fields = body.custom_fields;
      return reply({ id: "bug", name: body.name, status: { status: "reported", type: "open" }, list: { id: "test-list" } });
    }
    if (path === "/api/v2/task/bug") return reply({ custom_fields: fields });
    if (path === `/api/v2/task/bug/field/${CUSTOM_FIELD_IDS.note}`) {
      if (failField) return reply({ error: "write failed" }, 500);
      fields = [{ id: CUSTOM_FIELD_IDS.note, value: body.value }];
      return reply({});
    }
    if (path === "/api/v2/task/bug/comment") return reply({}, failComment ? 500 : 200);
    throw new Error(`Unexpected request: ${path}`);
  });
  return calls;
}

const report = {
  bugId: "bug",
  ticketId: "ticket",
  portalId: "portal",
  details: "The school cannot sign in.",
  userName: "Agent 06",
  userEmail: "person@example.test"
};

const writes = (calls) => calls.filter(({ path }) => path.includes("/field/"));
const comments = (calls) => calls.filter(({ path }) => path.endsWith("/comment"));

test("uses the clicking user's display name, preserving leading zeroes", () => {
  assert.equal(getAgentIdentity(" Agent   06 ", "person@example.test"), "Agent 06");
  assert.equal(getAgentIdentity("Kimberly Smith", "person@example.test"), "Kimberly Smith");
  assert.equal(getAgentIdentity("", "person@example.test"), "person@example.test");
  assert.equal(getAgentIdentity(null, null), "Unknown agent");
});

test("new bug custom fields retain ticket and school data alongside the agent", () => {
  const fields = buildCustomFields({ createdBy: "Agent 06", ticketUrl: "https://example.test/ticket", school: "Test School" });
  assert.equal(fields.find(({ id }) => id === CUSTOM_FIELD_IDS.note).value, "Filed from HubSpot by Agent 06");
  assert.equal(fields.find(({ id }) => id === CUSTOM_FIELD_IDS.ticketUrl).value, "https://example.test/ticket");
  assert.match(fields.find(({ id }) => id === CUSTOM_FIELD_IDS.reportingSchools).value, /Test School/);
});

test("existing bug gets the agent in both its preserved Note and report comment", async (t) => {
  const calls = mockApis(t);
  await addReportToBug(report);
  assert.equal(writes(calls)[0].body.value, "Existing QA notes\nFiled from HubSpot by Agent 06");
  const comment = comments(calls)[0].body;
  assert.match(comment.comment_text, /Filed by: Agent 06/);
  assert.match(comment.comment_text, /School: Test School/);
  assert.match(comment.comment_text, /Ticket: https:\/\/app.hubspot.com\/contacts\/portal\/ticket\/ticket/);
  assert.match(comment.comment_text, /The school cannot sign in\./);
  assert.equal(comment.notify_all, false);
});

test("creating and linking a new bug records the name and immediately adds activity", async (t) => {
  const calls = mockApis(t);
  await createBug({ ...report, name: "Sign in problem", describe: "Cannot sign in" });
  await addReportToBug({ ...report, details: undefined, justCreated: true });
  const creation = calls.find(({ path, method }) => path === "/api/v2/list/test-list/task" && method === "POST");
  assert.equal(creation.body.custom_fields.find(({ id }) => id === CUSTOM_FIELD_IDS.note).value, "Filed from HubSpot by Agent 06");
  assert.equal(writes(calls).length, 0);
  assert.match(comments(calls)[0].body.comment_text, /^Bug created from HubSpot\n/);
  assert.match(comments(calls)[0].body.comment_text, /Filed by: Agent 06/);
});

test("repeat reports do not duplicate the agent's Note entry", async (t) => {
  const calls = mockApis(t);
  await addReportToBug(report);
  await addReportToBug({ ...report, details: "More detail" });
  assert.equal(writes(calls).length, 1);
  assert.equal(comments(calls).length, 2);
});

test("concurrent reports preserve both agents in the Note", async (t) => {
  const calls = mockApis(t);
  await Promise.all([addReportToBug(report), addReportToBug({ ...report, userName: "Agent 27" })]);
  assert.equal(writes(calls).at(-1).body.value, "Existing QA notes\nFiled from HubSpot by Agent 06\nFiled from HubSpot by Agent 27");
  assert.equal(comments(calls).length, 2);
});

test("existing-bug reports still require details", async (t) => {
  const calls = mockApis(t);
  await assert.rejects(addReportToBug({ ...report, details: " " }), { status: 400 });
  await assert.rejects(addReportToBug({ ...report, details: "x".repeat(5001) }), { status: 400 });
  assert.equal(calls.length, 0);
});

test("missing Note field fails clearly without a partial activity entry", async (t) => {
  const calls = mockApis(t, { fieldMissing: true });
  await assert.rejects(addReportToBug(report), /missing the Note field/);
  assert.equal(comments(calls).length, 0);
});

test("field and comment failures propagate so the route cannot report a successful link", async (t) => {
  const calls = mockApis(t, { failField: true });
  await assert.rejects(addReportToBug(report), /write failed/);
  assert.equal(comments(calls).length, 0);
  t.mock.restoreAll();
  mockApis(t, { failComment: true });
  await assert.rejects(addReportToBug(report), /status 500/);
});
