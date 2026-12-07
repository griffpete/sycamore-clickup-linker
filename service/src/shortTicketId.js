import { config } from "./config.js";
import { batchReadObjects, hubspotRequest, searchTickets, updateTicketProperties } from "./hubspot.js";

const PAGE_LIMIT = 100;
const MAX_PAGES = 100;
const ASSOCIATION_BATCH = 1000;
const PRIMARY_COMPANY_TYPE_ID = 26;
const MAX_ASSIGN_ATTEMPTS = 3;

let running = false;

export function formatShortId(schoolId, number) {
  return `SS${schoolId}-${number}`;
}

export function parseSuffix(shortId) {
  const match = /-(\d+)$/.exec(shortId ?? "");
  return match ? Number(match[1]) : null;
}

async function searchAllTickets(filters, properties, direction) {
  const tickets = [];
  let after;

  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await searchTickets({
      filterGroups: [{ filters }],
      properties,
      sorts: [{ propertyName: "createdate", direction }],
      limit: PAGE_LIMIT,
      after
    });

    tickets.push(...data.results);
    after = data.paging?.next?.after;

    if (!after) {
      break;
    }
  }

  return tickets;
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

async function getHighestNumber(companyId) {
  const tickets = await searchAllTickets(
    [
      { propertyName: "associations.company", operator: "EQ", value: String(companyId) },
      { propertyName: config.shortIdTicketProperty, operator: "HAS_PROPERTY" }
    ],
    [config.shortIdTicketProperty],
    "ASCENDING"
  );

  return tickets.reduce(
    (highest, ticket) => Math.max(highest, parseSuffix(ticket.properties?.[config.shortIdTicketProperty]) ?? 0),
    0
  );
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
  const companyByTicket = await getPrimaryCompanyIds(ticketIds);
  const companyIds = [...new Set(companyByTicket.values())];
  const schoolByCompany = await getSchoolIds(companyIds);
  const lastNumber = new Map();

  for (const ticketId of ticketIds) {
    const companyId = companyByTicket.get(ticketId);

    if (!companyId) {
      summary.noCompany++;
      continue;
    }

    const schoolId = schoolByCompany.get(companyId);

    if (!schoolId) {
      summary.noSchoolId++;
      continue;
    }

    if (!lastNumber.has(companyId)) {
      lastNumber.set(companyId, await getHighestNumber(companyId));
    }

    let assigned = false;

    for (let attempt = 1; attempt <= MAX_ASSIGN_ATTEMPTS && !assigned; attempt++) {
      const number = lastNumber.get(companyId) + 1;
      const shortId = formatShortId(schoolId, number);

      if (dryRun) {
        lastNumber.set(companyId, number);
        summary.planned.push({ ticketId, shortId });
        assigned = true;
        break;
      }

      try {
        await updateTicketProperties(ticketId, { [config.shortIdTicketProperty]: shortId });
        lastNumber.set(companyId, number);
        summary.assigned++;
        assigned = true;
      } catch (error) {
        if (!isConflict(error)) {
          console.log(`Short ID for ticket ${ticketId} failed: ${error.message}`);
          break;
        }

        lastNumber.set(companyId, await getHighestNumber(companyId));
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
        `Short IDs: assigned ${summary.assigned}, no company ${summary.noCompany}, no school ID ${summary.noSchoolId}, failed ${summary.failed}`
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
