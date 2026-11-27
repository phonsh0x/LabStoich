const channels = new Map<string, BroadcastChannel>();
const revisions = new Map<string, number>();
const eventName = (databaseName: string) => 'labstoich:inventory-changed:' + databaseName;

function observeRevision(databaseName: string, revision: number): void {
  const previous = revisions.get(databaseName);
  if (previous !== undefined && previous >= revision) return;
  revisions.set(databaseName, revision);
  window.dispatchEvent(new CustomEvent(eventName(databaseName), { detail: revision }));
}

function channel(databaseName: string): BroadcastChannel | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  let current = channels.get(databaseName);
  if (!current) {
    try { current = new BroadcastChannel(eventName(databaseName)); }
    catch { return undefined; }
    current.addEventListener('message', (event: MessageEvent<unknown>) => {
      const value = event.data;
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) observeRevision(databaseName, value);
    });
    channels.set(databaseName, current);
  }
  return current;
}

export function announceInventoryChange(databaseName: string, revision: number): void {
  observeRevision(databaseName, revision);
  try { channel(databaseName)?.postMessage(revision); }
  catch { /* 通知失败时可见页仍会核对修订。 */ }
}

export function onInventoryChange(databaseName: string, listener: (revision: number) => void): () => void {
  channel(databaseName);
  const handle = (event: Event) => listener((event as CustomEvent<number>).detail);
  window.addEventListener(eventName(databaseName), handle);
  return () => window.removeEventListener(eventName(databaseName), handle);
}

/** 补偿提交后页面关闭、未能通知其他页面的窗口。 */
export function monitorInventoryRevision(databaseName: string, read: () => Promise<number>): void {
  let reading = false;
  const check = async () => {
    if (reading || document.visibilityState === 'hidden') return;
    reading = true;
    try { observeRevision(databaseName, await read()); }
    catch { /* 正常查询和恢复入口会报告存储错误。 */ }
    finally { reading = false; }
  };
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  window.setInterval(check, 1500);
  void check();
}
