'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readServiceVersion(dir) {
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.service-manifest.json'), 'utf8'));
        return { version: manifest.version, commit: manifest.commit, committedAtMs: manifest.committedAtMs };
    } catch {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
            return { version: pkg.version, commit: null };
        } catch {
            return null;
        }
    }
}

function compareVersions(left, right) {
    const semver = require('semver');
    if (!semver.valid(left) || !semver.valid(right)) return null;
    return semver.compare(left, right);
}

function shouldInstallBundledService(currentDir, bundledDir) {
    if (!fs.existsSync(path.join(currentDir, 'index.js'))) return true;
    const current = readServiceVersion(currentDir);
    const bundled = readServiceVersion(bundledDir);
    const order = compareVersions(bundled?.version, current?.version);
    if (order !== 0) return order === 1;

    // Before pinned builds, Desktop wrote Date.now() and several snapshots
    // shared a package version. Never infer chronology from a commit hash.
    if (fs.existsSync(path.join(currentDir, '.service-manifest.json')) ||
        !/^[a-f0-9]{40}$/.test(bundled.commit) || !Number.isSafeInteger(bundled.committedAtMs)) return false;
    try {
        const legacy = fs.readFileSync(path.join(currentDir, '.snapshot-version'), 'utf8').trim();
        return /^[1-9]\d{12}$/.test(legacy) && Number(legacy) < bundled.committedAtMs;
    } catch {
        return false;
    }
}

module.exports = { readServiceVersion, compareVersions, shouldInstallBundledService };
