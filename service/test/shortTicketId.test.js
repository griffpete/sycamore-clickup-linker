import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, {
  PUBLIC_BASE_URL: "https://example.test",
  HUBSPOT_CLIENT_SECRET: "test",
  HUBSPOT_ACCESS_TOKEN: "test",
  CLICKUP_API_TOKEN: "test",
  CLICKUP_WORKSPACE_ID: "test"
});

const { assignShortTicketIds, formatShortId, parseSuffix } = await import("../src/shortTicketId.js");

function mockHubSpot(t, { rejectFirstWrite = false } = {}) {
  const writes = [];
  let rejected = false;
  const existing = { A: [{ id: "900", properties: { short_ticket_id: "SS2634-3" } }, { id: "901", properties: { short_ticket_id: "SS2634-12" } }] };
  const associations = {
    1: { company: "A" },
    2: { company: "A" },
    3: { company: "B" },
    4: null,
    5: { company: "C" }
  };
  const companies = { A: "2634", B: "77", C: "" };

  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const { pathname } = new URL(url);
    const method = options.method ?? "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });

    if (pathname === "/crm/v3/objects/tickets/search") {
      const fallbackFilter = body.filterGroups[0].filters.find((filter) => filter.operator === "CONTAINS_TOKEN");

      if (fallbackFilter) {
        return reply({ results: [{ id: "800", properties: { short_ticket_id: "NO_ID-7" } }] });
      }

      const companyFilter = body.filterGroups[0].filters.find((filter) => filter.propertyName === "associations.company");

      if (companyFilter) {
        return reply({ results: existing[companyFilter.value] ?? [] });
      }

      return reply({ results: [1, 2, 3, 4, 5].map((id) => ({ id: String(id), properties: {} })) });
    }

    if (pathname === "/crm/v4/associations/tickets/companies/batch/read") {
      return reply({
        results: body.inputs
          .filter(({ id }) => associations[id])
          .map(({ id }) => ({
            from: { id },
            to: [{ toObjectId: associations[id].company, associationTypes: [{ typeId: 26 }] }]
          }))
      });
    }

    if (pathname === "/crm/v3/objects/companies/batch/read") {
      return reply({
        results: body.inputs.map(({ id }) => ({ id, properties: { school_id: companies[id] } }))
      });
    }

    if (method === "PATCH") {
      const ticketId = pathname.split("/").pop();

      if (rejectFirstWrite && !rejected) {
        rejected = true;
        existing.A.push({ id: "902", properties: { short_ticket_id: "SS2634-13" } });
        return reply({ message: "duplicate" }, 409);
      }

      writes.push({ ticketId, shortId: body.properties.short_ticket_id });
      return reply({ id: ticketId });
    }

    throw new Error(`Unexpected ${method} ${pathname}`);
  });

  return writes;
}

test("formats and parses short ids", () => {
  assert.equal(formatShortId("2634", 10), "SS2634-10");
  assert.equal(formatShortId("SC1029", 4), "SC1029-4");
  assert.equal(parseSuffix("SS2634-10"), 10);
  assert.equal(parseSuffix("garbage"), null);
});

test("numbers tickets per school in creation order and gives a global NO_ID number to ones it cannot place", async (t) => {
  const writes = mockHubSpot(t);
  const summary = await assignShortTicketIds();

  assert.deepEqual(writes, [
    { ticketId: "1", shortId: "SS2634-13" },
    { ticketId: "2", shortId: "SS2634-14" },
    { ticketId: "3", shortId: "SS77-1" },
    { ticketId: "4", shortId: "NO_ID-8" },
    { ticketId: "5", shortId: "NO_ID-9" }
  ]);
  assert.equal(summary.assigned, 5);
  assert.equal(summary.noCompany, 1);
  assert.equal(summary.noSchoolId, 1);
});

test("dry run writes nothing", async (t) => {
  const writes = mockHubSpot(t);
  const summary = await assignShortTicketIds({ dryRun: true });

  assert.equal(writes.length, 0);
  assert.equal(summary.planned.length, 5);
});

test("retries with a fresh number when HubSpot reports a duplicate", async (t) => {
  const writes = mockHubSpot(t, { rejectFirstWrite: true });
  await assignShortTicketIds();

  assert.deepEqual(writes[0], { ticketId: "1", shortId: "SS2634-14" });
});
