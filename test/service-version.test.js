'use strict';

require('./offline-electron');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compareVersions, shouldInstallBundledService } = require('../src/main/service-version');
const { resolveServiceDir } = require('../src/main/ipc-handlers');

test('migrates a dated legacy snapshot once, preserving local data and the newer audio settings', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-legacy-'));
    const resources = process.resourcesPath;
    t.after(() => {
        process.resourcesPath = resources;
        fs.rmSync(root, { recursive: true, force: true });
    });
    process.resourcesPath = path.join(root, 'resources');
    const bundled = path.join(process.resourcesPath, 'service', 'bundled');
    const current = path.join(root, 'service', 'current');
    const manifest = { version: '17.0.0', commit: 'a'.repeat(40), committedAtMs: 1796024916000 };
    for (const dir of [current, bundled]) {
        fs.mkdirSync(path.join(dir, 'src', 'music'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'data'));
        fs.writeFileSync(path.join(dir, 'index.js'), '');
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: manifest.version }));
        for (const file of ['.env', 'cookies.txt', 'data/local.json']) {
            fs.writeFileSync(path.join(dir, file), dir === current ? 'local' : 'bundled');
        }
    }
    const marker = path.join(current, '.snapshot-version');
    const extractor = path.join('src', 'music', 'ytdlp.js');
    fs.writeFileSync(path.join(current, extractor), '--buffer-size 16M');
    fs.writeFileSync(path.join(bundled, extractor), 'stream');
    fs.writeFileSync(path.join(bundled, '.snapshot-version'), manifest.commit);
    fs.writeFileSync(path.join(bundled, '.service-manifest.json'), JSON.stringify(manifest));
    assert.equal(shouldInstallBundledService(current, bundled), false);
    for (const unknown of ['invalid', '1796024916000', '1796024916001', 'b'.repeat(40)]) {
        fs.writeFileSync(marker, unknown);
        assert.equal(shouldInstallBundledService(current, bundled), false);
    }
    fs.writeFileSync(marker, '1795389201694');
    assert.equal(shouldInstallBundledService(current, bundled), true);
    assert.equal(await resolveServiceDir({ dataDir: root }), current);
    assert.equal(fs.readFileSync(path.join(current, extractor), 'utf8'), 'stream');
    for (const file of ['.env', 'cookies.txt', 'data/local.json']) {
        assert.equal(fs.readFileSync(path.join(current, file), 'utf8'), 'local');
    }
    assert.equal(shouldInstallBundledService(current, bundled), false);
    fs.writeFileSync(marker, '1795389201694');
    assert.equal(shouldInstallBundledService(current, bundled), false);
});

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
