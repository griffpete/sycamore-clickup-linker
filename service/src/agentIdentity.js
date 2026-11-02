export function getAgentIdentity(userName, userEmail) {
  const name = typeof userName === "string" ? userName.replace(/\s+/g, " ").trim() : "";
  const email = typeof userEmail === "string" ? userEmail.trim().toLowerCase() : "";
  return name || email || "Unknown agent";
}

export function buildAgentNote(agent) {
  return `Filed from HubSpot by ${agent}`;
}
