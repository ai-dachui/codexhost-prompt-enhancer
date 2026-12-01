export function requestEntries(request) {
  const messages = request.messages.map(({ role, content }, index) => ({
    role, content, field: `messages[${index}]`,
  }));
  if (typeof request.system === "string") messages.unshift({ role: "system", content: request.system, field: "system" });
  return messages;
}

export function requestParts(request) {
  const entries = requestEntries(request);
  const collect = (role) => entries.filter((message) => message.role === role)
    .map((message) => message.content).join("\n\n");
  return { system: collect("system"), user: collect("user") };
}
