/**
 * disk-space module — DM the owner when the install's volume runs low.
 *
 * A full disk stops Docker Desktop (it shuts its VM down when it cannot write
 * its own log), and with it the credential gateway, so every agent goes quiet
 * with nothing in chat to say why. This checks free space every 10 minutes and
 * warns while it is under NANOCLAW_DISK_WARN_GB (default 15), at most once
 * every 6 hours, plus one note when it recovers.
 */
import fs from 'fs';

import { getDeliveryAdapter } from '../../delivery.js';
import { readEnvFile } from '../../env.js';
import { onHostShutdown, onHostStart } from '../../host-lifecycle.js';
import { log } from '../../log.js';
import { pickApprovalDelivery } from '../approvals/primitive.js';
import { getOwners } from '../permissions/db/user-roles.js';

const CHECK_MS = 10 * 60_000;
const REPEAT_MS = 6 * 60 * 60_000;
const DEFAULT_WARN_GB = 15;

export function parseWarnGb(raw: string | undefined): number {
  const gb = Number(raw);
  return raw && Number.isFinite(gb) && gb > 0 ? gb : DEFAULT_WARN_GB;
}

export interface DiskState {
  lastWarnAt: number;
  low: boolean;
}

/** Pure: what, if anything, to tell the owner after a reading. */
export function decideDiskNotice(
  freeGb: number,
  warnGb: number,
  state: DiskState,
  now: number,
): { notice: 'low' | 'recovered' | null; state: DiskState } {
  if (freeGb < warnGb) {
    if (state.low && now - state.lastWarnAt < REPEAT_MS) return { notice: null, state };
    return { notice: 'low', state: { low: true, lastWarnAt: now } };
  }
  if (state.low) return { notice: 'recovered', state: { low: false, lastWarnAt: state.lastWarnAt } };
  return { notice: null, state };
}

function readFree(dir: string): { freeGb: number; totalGb: number } {
  const s = fs.statfsSync(dir);
  return { freeGb: (s.bavail * s.bsize) / 1e9, totalGb: (s.blocks * s.bsize) / 1e9 };
}

async function tellOwner(text: string): Promise<void> {
  const adapter = getDeliveryAdapter();
  if (!adapter) return;
  const owners = (await getOwners()).map((o) => o.user_id);
  const target = await pickApprovalDelivery(owners, '');
  if (!target) {
    log.warn('disk-space: no owner DM to warn', { text });
    return;
  }
  await adapter.deliver(
    target.messagingGroup.channel_type,
    target.messagingGroup.platform_id,
    null,
    'chat-sdk',
    JSON.stringify({ text }),
    undefined,
    target.messagingGroup.instance,
  );
}

let timer: NodeJS.Timeout | undefined;
let state: DiskState = { lastWarnAt: 0, low: false };

async function check(warnGb: number): Promise<void> {
  const { freeGb, totalGb } = readFree(process.cwd());
  const decided = decideDiskNotice(freeGb, warnGb, state, Date.now());
  state = decided.state;
  if (!decided.notice) return;
  const free = freeGb.toFixed(1);
  const text =
    decided.notice === 'low'
      ? `⚠️ Disk space is low on the NanoClaw Mac: ${free} GB free of ${totalGb.toFixed(0)} GB. If it fills, Docker stops and I go offline until space is freed.`
      : `✅ Disk space is back to ${free} GB free.`;
  log.warn('disk-space: notifying owner', { freeGb: +free, warnGb, notice: decided.notice });
  await tellOwner(text);
}

onHostStart(({ signal }) => {
  const warnGb = parseWarnGb(
    process.env.NANOCLAW_DISK_WARN_GB || readEnvFile(['NANOCLAW_DISK_WARN_GB']).NANOCLAW_DISK_WARN_GB,
  );
  const run = () => void check(warnGb).catch((err) => log.warn('disk-space check failed', { err }));
  // First reading after channel adapters have had a moment to come up.
  timer = setTimeout(function tick() {
    if (signal.aborted) return;
    run();
    timer = setTimeout(tick, CHECK_MS);
  }, 60_000);
});

onHostShutdown(() => {
  if (timer) clearTimeout(timer);
  timer = undefined;
});
