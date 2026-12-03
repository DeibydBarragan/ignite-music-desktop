'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compareVersions, shouldInstallBundledService } = require('../src/main/service-version');

test('bundled service only replaces an older installed version', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-service-version-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const current = path.join(root, 'current');
    const bundled = path.join(root, 'bundled');
    fs.mkdirSync(current);
    fs.mkdirSync(bundled);
    fs.writeFileSync(path.join(current, 'index.js'), '');
    fs.writeFileSync(path.join(current, 'package.json'), JSON.stringify({ version: '17.1.0' }));
    fs.writeFileSync(path.join(bundled, 'package.json'), JSON.stringify({ version: '17.0.0' }));
    assert.equal(shouldInstallBundledService(current, bundled), false);
    fs.writeFileSync(path.join(bundled, 'package.json'), JSON.stringify({ version: '17.2.0' }));
    assert.equal(shouldInstallBundledService(current, bundled), true);
    fs.rmSync(path.join(current, 'index.js'));
    assert.equal(shouldInstallBundledService(current, bundled), true);
});

test('unknown versions never replace an installed service', () => {
    assert.equal(compareVersions('17.0.0', '17.0.0'), 0);
    assert.equal(compareVersions('17.0.1', '17.0.0'), 1);
    assert.equal(compareVersions('17.0.0', '17.0.1'), -1);
    assert.equal(compareVersions('latest', '17.0.0'), null);
});
