let enabled = false;
export function setLogging(value: boolean) {
  enabled = value;
}
export function log(event: string, details?: unknown) {
  if (enabled) console.debug("[LocalVersions]", event, details ?? "");
}
