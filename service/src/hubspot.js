import { config } from "./config.js";
import { requestJson } from "./http.js";

const HUBSPOT_API = "https://api.hubapi.com";

export function hubspotRequest(method, path, body) {
  return requestJson(
    `${HUBSPOT_API}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${config.hubspotAccessToken}`,
        "Content-Type": "application/json"
      },
      body: body ? JSON.stringify(body) : undefined
    },
    `HubSpot ${method} ${path}`
  );
}

export async function hubspotGetOrNull(path) {
  try {
    return await hubspotRequest("GET", path);
  } catch (error) {
    if (error.status === 404) {
      return null;
    }

    throw error;
  }
}

export function getTicketProperties(ticketId, propertyNames) {
  return hubspotRequest(
    "GET",
    `/crm/v3/objects/tickets/${encodeURIComponent(ticketId)}?properties=${propertyNames.join(",")}`
  );
}

export function updateTicketProperties(ticketId, properties) {
  return hubspotRequest("PATCH", `/crm/v3/objects/tickets/${encodeURIComponent(ticketId)}`, { properties });
}

export function searchTickets(body) {
  return hubspotRequest("POST", "/crm/v3/objects/tickets/search", body);
}

export async function getAssociatedIds(fromType, fromId, toType) {
  const ids = [];
  let after = "";

  do {
    const query = after ? `?limit=500&after=${encodeURIComponent(after)}` : "?limit=500";
    const data = await hubspotRequest("GET", `/crm/v4/objects/${fromType}/${encodeURIComponent(fromId)}/associations/${toType}${query}`);
    ids.push(...(data.results ?? []).map((result) => String(result.toObjectId)));
    after = data.paging?.next?.after ?? "";
  } while (after);

  return ids;
}

export async function batchReadObjects(objectType, ids, properties) {
  const results = [];

  for (let start = 0; start < ids.length; start += 100) {
    const data = await hubspotRequest("POST", `/crm/v3/objects/${objectType}/batch/read`, {
      properties,
      inputs: ids.slice(start, start + 100).map((id) => ({ id }))
    });
    results.push(...(data.results ?? []));
  }

  return results;
}

export function getFile(fileId) {
  return hubspotGetOrNull(`/files/v3/files/${encodeURIComponent(fileId)}`);
}

export async function getFileSignedUrl(fileId) {
  const data = await hubspotRequest("GET", `/files/v3/files/${encodeURIComponent(fileId)}/signed-url?expirationSeconds=300`);
  return data.url;
}
