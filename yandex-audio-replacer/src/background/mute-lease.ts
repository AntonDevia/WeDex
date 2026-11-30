export interface MuteInfo {
  muted: boolean;
  reason?: string;
  extensionId?: string;
}
export function owned(
  info: MuteInfo | undefined,
  extensionId: string,
): boolean {
  return (
    !!info?.muted &&
    info.reason === "extension" &&
    info.extensionId === extensionId
  );
}
let writes: Promise<void> = Promise.resolve();
async function mark(tabId: number, value: boolean) {
  writes = writes
    .catch(() => {})
    .then(async () => {
      const stored = await chrome.storage.session.get("muteLeases");
      const leases = (stored.muteLeases ?? {}) as Record<string, boolean>;
      if (value) leases[tabId] = true;
      else delete leases[tabId];
      await chrome.storage.session.set({ muteLeases: leases });
    });
  return writes;
}
export async function acquireMute(tabId: number) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.mutedInfo?.muted) return false;
  // Persist intent before muting, so a restarted worker can recover the lease.
  await mark(tabId, true);
  await chrome.tabs.update(tabId, { muted: true });
  return ownsMute(tabId);
}
export async function ownsMute(tabId: number) {
  return owned((await chrome.tabs.get(tabId)).mutedInfo, chrome.runtime.id);
}
export async function releaseMute(tabId: number) {
  try {
    if (await ownsMute(tabId))
      await chrome.tabs.update(tabId, { muted: false });
  } catch (e) {
    // Closed tabs do not need restoration. Other errors must remain observable.
    if (await chrome.tabs.get(tabId).catch(() => null)) throw e;
  }
  await mark(tabId, false);
}
export async function recoverMutes() {
  const stored = await chrome.storage.session.get("muteLeases");
  for (const id of Object.keys(stored.muteLeases ?? {}))
    await releaseMute(Number(id));
}
