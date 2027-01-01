import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Published upstream release, verified without modifying installed source.
export const publishedRelease = Object.freeze({
  version: '1.7.0',
  integrity: 'sha512-eE8X2Vwr9PRJiSjqY5fNwHJDOd5YWiCYv9x72Ur0NnK5NtqfMdgoKePqTZLgz59fOwdEzM/a/S9IK83AXN08XQ==',
  rsaHash: '54a6c30d2f19216ce22cdcfb59e9abc87d7a0d3daaac69af5952e28f003e5350',
  vulnerableRsaHash: 'b512b678bcf90b55011f40f881f35323fe48be554f94b47d702167ab158b2d50',
});

export const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const hash = (source) => createHash('sha256').update(source).digest('hex');

export function forgePaths(root = mobileRoot) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const entries = Object.entries(lock.packages ?? {}).filter(([path]) => path.endsWith('/node-forge'));
  if (!entries.length) throw new Error('Expected node-forge in the mobile lockfile; review the verified release.');
  for (const [path, entry] of entries) {
    if (!/^node_modules\/(?:[^.][^/]*\/)*node-forge$/.test(path) ||
        entry.version !== publishedRelease.version || entry.integrity !== publishedRelease.integrity) {
      throw new Error(`Unexpected node-forge dependency at ${path}; review the published release before upgrading.`);
    }
    const installed = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8'));
    if (installed.name !== 'node-forge' || installed.version !== publishedRelease.version) {
      throw new Error(`Unexpected installed node-forge at ${path}`);
    }
  }
  return entries.map(([path]) => path);
}

export function verifyForgePatch(root = mobileRoot) {
  const paths = forgePaths(root);
  for (const path of paths) {
    if (hash(readFileSync(join(root, path, 'lib/rsa.js'))) !== publishedRelease.rsaHash) {
      throw new Error(`Unverified or changed RSA verifier at ${path}. Run npm ci with the reviewed lockfile.`);
    }
  }
  return paths;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyForgePatch();
  console.log('Verified published node-forge 1.7.0 canonical DER verifier; no local patch.');
}
