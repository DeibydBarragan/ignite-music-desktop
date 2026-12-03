'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readServiceVersion(dir) {
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.service-manifest.json'), 'utf8'));
        return { version: manifest.version, commit: manifest.commit };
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
    const parse = (value) => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value)
        ? value.split('.').map(Number) : null;
    const a = parse(left);
    const b = parse(right);
    if (!a || !b) return null;
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
    }
    return 0;
}

function shouldInstallBundledService(currentDir, bundledDir) {
    if (!fs.existsSync(path.join(currentDir, 'index.js'))) return true;
    const current = readServiceVersion(currentDir);
    const bundled = readServiceVersion(bundledDir);
    const order = compareVersions(bundled?.version, current?.version);
    return order !== null && order > 0;
}

module.exports = { readServiceVersion, compareVersions, shouldInstallBundledService };
