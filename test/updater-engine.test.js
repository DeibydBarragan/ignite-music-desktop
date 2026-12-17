'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { UpdaterEngine, isNewerVersion } = require('../src/main/updater-engine');

describe('Fase 6: Updater Engine Unit Tests', () => {
    test('isNewerVersion compares semver strings accurately', () => {
        assert.equal(isNewerVersion('1.0.0', '1.0.1'), true);
        assert.equal(isNewerVersion('1.0.0', '1.1.0'), true);
        assert.equal(isNewerVersion('1.0.0', '2.0.0'), true);
        assert.equal(isNewerVersion('v1.0.0', 'v1.0.1'), true);
        assert.equal(isNewerVersion('1.5.0', '1.5.0'), false);
        assert.equal(isNewerVersion('2.0.0', '1.9.9'), false);
        assert.equal(isNewerVersion('1.2.3', '1.2.2'), false);
        assert.equal(isNewerVersion('', '1.0.0'), false);
        assert.equal(isNewerVersion('1.0.0', ''), false);
    });

    test('actualiza el extractor de reproducción sin arrancar el bot', async (t) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-ytdlp-test-'));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const updater = new UpdaterEngine(dir);
        const installer = path.join(updater.currentDir, 'src/core/binaries/installers/ytdlp.js');
        fs.mkdirSync(path.dirname(installer), { recursive: true });
        fs.writeFileSync(path.join(updater.currentDir, 'index.js'), 'throw Error("unexpected bot start");');
        assert.equal((await updater.updateYtDlp()).success, false);
        fs.writeFileSync(installer, `
            exports.installYtDlp = async () => {
                const fs = require('node:fs');
                fs.mkdirSync('bin/yt-dlp-dist', { recursive: true });
                fs.writeFileSync('bin/yt-dlp-dist/probe', 'ok');
                return '2026.10.15';
            };
        `);
        assert.deepEqual(await updater.updateYtDlp(), { success: true, version: '2026.10.15' });
        assert.ok(fs.existsSync(path.join(updater.currentDir, 'bin/yt-dlp-dist/probe')));
        assert.ok(!fs.existsSync(path.join(dir, 'bin')));
        fs.writeFileSync(installer, 'exports.installYtDlp = async () => { throw Error("private"); };');
        const failed = await updater.updateYtDlp();
        assert.equal(failed.success, false);
        assert.doesNotMatch(failed.error, /private/);
    });
});
