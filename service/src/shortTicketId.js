import { config } from "./config.js";
import { batchReadObjects, hubspotRequest, searchTickets, updateTicketProperties } from "./hubspot.js";

const PAGE_LIMIT = 100;
const MAX_PAGES = 99;
const ASSOCIATION_BATCH = 1000;
const PRIMARY_COMPANY_TYPE_ID = 26;
const MAX_ASSIGN_ATTEMPTS = 3;
const FALLBACK_PREFIX = "NO_ID";

let running = false;

export function formatShortId(schoolId, number) {
  const prefixed = /^[A-Za-z]/.test(schoolId) ? schoolId.toUpperCase() : `SS${schoolId}`;
  return `${prefixed}-${number}`;
}

export function parseSuffix(shortId) {
  const match = /-(\d+)$/.exec(shortId ?? "");
  return match ? Number(match[1]) : null;
}

async function searchWindow(filters, properties, direction) {
  const tickets = [];
  let after;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await searchTickets({
      filterGroups: [{ filters }],
      properties: [...new Set(["createdate", ...properties])],
      sorts: [{ propertyName: "createdate", direction }],
      limit: PAGE_LIMIT,
      after
    });

    tickets.push(...data.results);
    after = data.paging?.next?.after;

    if (!after) {
      return { tickets, complete: true };
    }
  }

  return { tickets, complete: false };
}

async function searchAllTickets(filters, properties, direction) {
  const tickets = [];
  const seen = new Set();
  let windowFilters = filters;

  while (true) {
    const { tickets: batch, complete } = await searchWindow(windowFilters, properties, direction);
    const fresh = batch.filter((ticket) => !seen.has(String(ticket.id)));

    for (const ticket of fresh) {
      seen.add(String(ticket.id));
      tickets.push(ticket);
    }

    if (complete || fresh.length === 0) {
      return tickets;
    }

    const boundary = String(Date.parse(batch[batch.length - 1].properties.createdate));
    const operator = direction === "ASCENDING" ? "GTE" : "LTE";
    windowFilters = [...filters, { propertyName: "createdate", operator, value: boundary }];
  }
}

function findUnassignedTickets() {
  return searchAllTickets(
    [{ propertyName: config.shortIdTicketProperty, operator: "NOT_HAS_PROPERTY" }],
    ["createdate"],
    "ASCENDING"
  );
}

async function getPrimaryCompanyIds(ticketIds) {
  const companyByTicket = new Map();

  for (let start = 0; start < ticketIds.length; start += ASSOCIATION_BATCH) {
    const data = await hubspotRequest("POST", "/crm/v4/associations/tickets/companies/batch/read", {
      inputs: ticketIds.slice(start, start + ASSOCIATION_BATCH).map((id) => ({ id }))
    });

    for (const result of data.results ?? []) {
      const targets = result.to ?? [];
      const primary = targets.find((target) =>
        (target.associationTypes ?? []).some((type) => type.typeId === PRIMARY_COMPANY_TYPE_ID)
      );
      const chosen = primary ?? targets[0];

      if (chosen) {
        companyByTicket.set(String(result.from.id), String(chosen.toObjectId));
      }
    }
  }

  return companyByTicket;
}

async function getSchoolIds(companyIds) {
  const companies = await batchReadObjects("companies", companyIds, [config.schoolIdCompanyProperty]);
  const schoolIds = new Map();

  for (const company of companies) {
    const schoolId = (company.properties?.[config.schoolIdCompanyProperty] ?? "").trim();

    if (schoolId) {
      schoolIds.set(String(company.id), schoolId);
    }
  }

  return schoolIds;
}

function highestSuffix(tickets) {
  return tickets.reduce(
    (highest, ticket) => Math.max(highest, parseSuffix(ticket.properties?.[config.shortIdTicketProperty]) ?? 0),
    0
  );
}

async function getHighestNumber(companyId) {
  const tickets = await searchAllTickets(
    [
      { propertyName: "associations.company", operator: "EQ", value: String(companyId) },
      { propertyName: config.shortIdTicketProperty, operator: "HAS_PROPERTY" }
    ],
    [config.shortIdTicketProperty],
    "ASCENDING"
  );

  return highestSuffix(tickets);
}

async function getHighestFallbackNumber() {
  const tickets = await searchAllTickets(
    [{ propertyName: config.shortIdTicketProperty, operator: "CONTAINS_TOKEN", value: `${FALLBACK_PREFIX}*` }],
    [config.shortIdTicketProperty],
    "ASCENDING"
  );

  return highestSuffix(tickets);
}

function isConflict(error) {
  return error.status === 409 || error.status === 400;
}

export async function assignShortTicketIds({ dryRun = false } = {}) {
  const summary = { assigned: 0, noCompany: 0, noSchoolId: 0, failed: 0, planned: [] };
  const unassigned = await findUnassignedTickets();

  if (unassigned.length === 0) {
    return summary;
  }

  const ticketIds = unassigned.map((ticket) => String(ticket.id));
  const createdById = new Map(unassigned.map((ticket) => [String(ticket.id), ticket.properties?.createdate ?? ""]));
  const companyByTicket = await getPrimaryCompanyIds(ticketIds);
  const companyIds = [...new Set(companyByTicket.values())];
  const schoolByCompany = await getSchoolIds(companyIds);
  const lastNumber = new Map();

  for (const ticketId of ticketIds) {
    const companyId = companyByTicket.get(ticketId);
    const schoolId = companyId ? schoolByCompany.get(companyId) : null;

    if (!companyId) {
      summary.noCompany++;
    } else if (!schoolId) {
      summary.noSchoolId++;
    }

    const counterKey = schoolId ? companyId : FALLBACK_PREFIX;
    const buildShortId = (number) => (schoolId ? formatShortId(schoolId, number) : `${FALLBACK_PREFIX}-${number}`);
    const loadHighest = () => (schoolId ? getHighestNumber(companyId) : getHighestFallbackNumber());

    if (!lastNumber.has(counterKey)) {
      lastNumber.set(counterKey, await loadHighest());
    }

    let assigned = false;

    for (let attempt = 1; attempt <= MAX_ASSIGN_ATTEMPTS && !assigned; attempt++) {
      const number = lastNumber.get(counterKey) + 1;
      const shortId = buildShortId(number);

      if (dryRun) {
        lastNumber.set(counterKey, number);
        summary.planned.push({ ticketId, shortId, companyId: companyId ?? "", schoolId: schoolId ?? "", createdate: createdById.get(ticketId) });
        assigned = true;
        break;
      }

      try {
        await updateTicketProperties(ticketId, { [config.shortIdTicketProperty]: shortId });
        lastNumber.set(counterKey, number);
        summary.assigned++;
        assigned = true;
      } catch (error) {
        if (!isConflict(error)) {
          console.log(`Short ID for ticket ${ticketId} failed: ${error.message}`);
          break;
        }

        lastNumber.set(counterKey, Math.max(await loadHighest(), number));
      }
    }

    if (!assigned) {
      summary.failed++;
    }
  }

  return summary;
}

export async function runShortIdPass() {
  if (running) {
    return null;
  }

  running = true;

  try {
    const summary = await assignShortTicketIds();

    if (summary.assigned > 0 || summary.failed > 0) {
      console.log(
        `Short IDs: assigned ${summary.assigned}, given NO_ID: no company ${summary.noCompany}, no school ID ${summary.noSchoolId}, failed ${summary.failed}`
      );
    }

    return summary;
  } catch (error) {
    console.log(`Short ID pass failed: ${error.message}`);
    return null;
  } finally {
    running = false;
  }
}

export function startShortIdJob() {
  if (!config.shortIdEnabled) {
    return;
  }

  runShortIdPass();
  setInterval(runShortIdPass, config.shortIdIntervalMs);
}
