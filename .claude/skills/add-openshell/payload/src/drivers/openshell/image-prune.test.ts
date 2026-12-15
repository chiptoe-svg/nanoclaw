import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { identityDir, pruneImageCache, selectPrunable, updateRecord, type PruneRecord } from './image-prune.js';

const id = (version: string, hash: string) =>
  `sandbox-prepared-rootfs-ext4-umoci-v4:openshell-${version}:image-account:${hash}`;
const boot = (version: string) => `sandbox-bootstrap-rootfs-ext4-v6-openshell-${version}-guest-aaa-bbb`;
const empty: PruneRecord = { current: {}, superseded: [] };

describe('updateRecord', () => {
  it('marks the identity a reference moved off as superseded', () => {
    const first = updateRecord(empty, [{ reference: 'img:felix', identity: id('0.1.12', 'old') }]);
    const next = updateRecord(first, [{ reference: 'img:felix', identity: id('0.1.12', 'new') }]);
    expect(next.current['img:felix']).toBe(id('0.1.12', 'new'));
    expect(next.superseded).toEqual([id('0.1.12', 'old')]);
  });

  it('un-supersedes an identity a reference moves back to', () => {
    const rec: PruneRecord = { current: { 'img:felix': id('0.1.12', 'new') }, superseded: [id('0.1.12', 'old')] };
    expect(updateRecord(rec, [{ reference: 'img:felix', identity: id('0.1.12', 'old') }]).superseded).toEqual([
      id('0.1.12', 'new'),
    ]);
  });
});

describe('selectPrunable', () => {
  const entries = [
    identityDir(id('0.1.10', 'a')),
    identityDir(id('0.1.12', 'a')),
    identityDir(id('0.1.12', 'old')),
    identityDir(id('0.1.12', 'unknown')),
    boot('0.1.9'),
    boot('0.1.12'),
    'overlay-templates',
    'preparations',
  ];

  it('drops other versions and superseded identities, keeps the rest', () => {
    const rec: PruneRecord = { current: {}, superseded: [id('0.1.12', 'old')] };
    expect(selectPrunable(entries, '0.1.12', rec, new Set())).toEqual([
      identityDir(id('0.1.10', 'a')),
      identityDir(id('0.1.12', 'old')),
      boot('0.1.9'),
    ]);
  });

  it('never drops a rootfs a live VM boots from', () => {
    const rec: PruneRecord = { current: {}, superseded: [id('0.1.12', 'old')] };
    const inUse = new Set([id('0.1.10', 'a'), id('0.1.12', 'old')]);
    expect(selectPrunable(entries, '0.1.12', rec, inUse)).toEqual([boot('0.1.9')]);
  });
});

describe('pruneImageCache', () => {
  let root: string;
  const mk = (...p: string[]) => fs.mkdirSync(path.join(root, ...p), { recursive: true });
  const write = (content: string, ...p: string[]) => fs.writeFileSync(path.join(root, ...p), content);
  const images = () => fs.readdirSync(path.join(root, 'state', 'images')).sort();

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'image-prune-'));
    mk('state', 'images', 'preparations');
    for (const entry of [identityDir(id('0.1.10', 'a')), identityDir(id('0.1.12', 'a')), boot('0.1.12')]) {
      mk('state', 'images', entry);
      write('x', 'state', 'images', entry, 'rootfs.ext4');
    }
    mk('state', 'sandboxes', 'vm1');
    write(id('0.1.12', 'a') + '\n', 'state', 'sandboxes', 'vm1', 'image-identity');
    write('img:felix\n', 'state', 'sandboxes', 'vm1', 'image-reference');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const run = () =>
    pruneImageCache({ stateDir: path.join(root, 'state'), version: '0.1.12', recordFile: path.join(root, 'rec.json') });

  it('removes other-version caches and records live identities', () => {
    run();
    expect(images()).toEqual([boot('0.1.12'), identityDir(id('0.1.12', 'a')), 'preparations'].sort());
    expect(JSON.parse(fs.readFileSync(path.join(root, 'rec.json'), 'utf8')).current).toEqual({
      'img:felix': id('0.1.12', 'a'),
    });
  });

  it('removes a superseded cache once its reference has moved on', () => {
    run();
    mk('state', 'images', identityDir(id('0.1.12', 'b')));
    write(id('0.1.12', 'b'), 'state', 'sandboxes', 'vm1', 'image-identity');
    run();
    expect(images()).toEqual([boot('0.1.12'), identityDir(id('0.1.12', 'b')), 'preparations'].sort());
  });

  it('does nothing while a preparation is in flight', () => {
    write('', 'state', 'images', 'preparations', 'job');
    run();
    expect(images()).toContain(identityDir(id('0.1.10', 'a')));
  });
});
