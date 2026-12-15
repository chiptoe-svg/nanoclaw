/**
 * Image prune — delete OpenShell VM rootfs caches nothing will boot again.
 *
 * The vm driver prepares one ext4 rootfs per (openshell version, image) under
 * `<state>/vm-driver/images/` and never removes one. Every OpenShell upgrade
 * and every per-group image rebuild leaves a 4–7 GB copy behind; on a small
 * disk that filled the volume and took Docker (and the gateway) down.
 *
 * Two kinds go, and only while no preparation is in flight and no live VM
 * boots from them:
 * - any rootfs (prepared or bootstrap) built by another OpenShell version, and
 * - a prepared rootfs an image reference has since moved off: the running VMs
 *   record which identity each image reference boots, and an identity this
 *   module saw a reference use before it moved is superseded.
 * A rootfs never seen in use is left alone, so a cache for a group that has
 * not run since this module started is kept.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { log } from '../../log.js';

const ROOTFS = /^sandbox-(?:prepared|bootstrap)-rootfs-.*?-openshell-(\d+\.\d+\.\d+)-/;

export interface PruneRecord {
  /** image reference → the rootfs identity it last booted */
  current: Record<string, string>;
  /** identities an image reference moved off, pending removal */
  superseded: string[];
}

export function defaultVmStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'openshell', 'vm-driver');
}

/** `sandbox-prepared-rootfs-ext4-umoci-v4:openshell-0.1.12:image-account:<h>` → its directory name. */
export function identityDir(identity: string): string {
  return identity.trim().replaceAll(':', '-');
}

/** Image identity per running VM, from the vm driver's per-sandbox files. */
export function readLiveIdentities(stateDir: string): Array<{ identity: string; reference: string }> {
  const sandboxes = path.join(stateDir, 'sandboxes');
  const out: Array<{ identity: string; reference: string }> = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(sandboxes);
  } catch {
    return out;
  }
  for (const entry of entries) {
    try {
      const identity = fs.readFileSync(path.join(sandboxes, entry, 'image-identity'), 'utf8').trim();
      const reference = fs.readFileSync(path.join(sandboxes, entry, 'image-reference'), 'utf8').trim();
      if (identity && reference) out.push({ identity, reference });
    } catch {
      // a sandbox still being created has no identity yet
    }
  }
  return out;
}

/** Pure: fold the live VMs into the record. */
export function updateRecord(record: PruneRecord, live: Array<{ identity: string; reference: string }>): PruneRecord {
  const current = { ...record.current };
  const superseded = new Set(record.superseded);
  for (const { identity, reference } of live) {
    const before = current[reference];
    if (before && before !== identity) superseded.add(before);
    current[reference] = identity;
  }
  for (const identity of Object.values(current)) superseded.delete(identity);
  return { current, superseded: [...superseded] };
}

/** Pure: which cache directories to delete. */
export function selectPrunable(
  entries: string[],
  version: string,
  record: PruneRecord,
  inUse: ReadonlySet<string>,
): string[] {
  const busy = new Set([...inUse].map(identityDir));
  const superseded = new Set(record.superseded.map(identityDir));
  return entries.filter((entry) => {
    const match = ROOTFS.exec(entry);
    if (!match || busy.has(entry)) return false;
    return match[1] !== version || superseded.has(entry);
  });
}

function readRecord(file: string): PruneRecord {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PruneRecord>;
    return { current: parsed.current ?? {}, superseded: parsed.superseded ?? [] };
  } catch {
    return { current: {}, superseded: [] };
  }
}

function dirBytes(dir: string): number {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirBytes(full);
    else if (entry.isFile()) total += fs.statSync(full).blocks * 512;
  }
  return total;
}

/** One pass. `version` is the installed OpenShell's (e.g. `0.1.12`). */
export function pruneImageCache(opts: { stateDir: string; version: string; recordFile: string }): void {
  const images = path.join(opts.stateDir, 'images');
  let entries: string[];
  try {
    entries = fs.readdirSync(images);
  } catch {
    return;
  }
  try {
    if (fs.readdirSync(path.join(images, 'preparations')).length > 0) return;
  } catch {
    // no preparations dir: nothing in flight
  }

  const live = readLiveIdentities(opts.stateDir);
  const record = updateRecord(readRecord(opts.recordFile), live);
  const doomed = selectPrunable(entries, opts.version, record, new Set(live.map((l) => l.identity)));

  for (const entry of doomed) {
    const dir = path.join(images, entry);
    let bytes = 0;
    try {
      bytes = dirBytes(dir);
    } catch {
      // sized best-effort
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      log.info('OpenShell: removed stale VM image cache', { entry, gb: +(bytes / 1e9).toFixed(1) });
    } catch (err) {
      log.warn('OpenShell: could not remove stale VM image cache', { entry, err });
    }
  }

  const removed = new Set(doomed);
  const next: PruneRecord = {
    current: record.current,
    superseded: record.superseded.filter((id) => !removed.has(identityDir(id)) && entries.includes(identityDir(id))),
  };
  fs.mkdirSync(path.dirname(opts.recordFile), { recursive: true });
  fs.writeFileSync(opts.recordFile, JSON.stringify(next, null, 2) + '\n');
}
