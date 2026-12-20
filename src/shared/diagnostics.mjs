// Only pass these helpers operation names and validated reason codes.
export function reportOperation(action, reason) {
  return action !== "clock" && action !== "presence" && reason !== "progress";
}

export function rayId(value) {
  return typeof value === "string" && /^[a-f0-9]{12,32}(?:-[A-Z]{3})?$/i.test(value)
    ? value : undefined;
}
