'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const tar = require('tar');
const { target, findService, findDesktop } = require('../src/main/update-feed');
const { isIdle, validateStartup, lifecycle } = require('../src/main/update-lifecycle');
const { UpdateManager } = require('../src/main/update-manager');
const { UpdaterEngine } = require('../src/main/updater-engine');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const sha512 = bytes => crypto.createHash('sha512').update(bytes).digest('base64');
const signed = meta => {
    const data = JSON.stringify(meta);
    return { data, signature: crypto.sign(null, Buffer.from(data), privateKey).toString('base64') };
};
const service = {
    kind: 'service', name: 'service-' + target + '.tar.gz', version: '17.1.0', target, minDesktop: '1.1.0',
    repository: 'DeibydBarragan/ignite-music', commit: 'a'.repeat(40), size: 20, sha512: sha512('fixture'),
};
function temp(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-ota-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
function feed(url) {
    if (url.includes('/releases?')) return Response.json([
        { tag_name: 'service-v18.0.0-beta.2', prerelease: true },
        { tag_name: 'service-v17.1.0' }, { tag_name: 'service-v19.0.0', draft: true },
        { tag_name: 'v20.0.0', zipball_url: 'untrusted' },
    ]);
    return Response.json(signed(url.includes('beta') ? { ...service, version: '18.0.0-beta.2' } : service));
}
test('compara el servicio instalado, aísla canales y comprueba Desktop mínimo', async () => {
    assert.equal(await findService(feed, '17.1.0', '1.1.0', 'stable', publicKey), null);
    assert.deepEqual(await findService(feed, '17.0.0', '1.1.0', 'stable', publicKey), service);
    assert.equal((await findService(feed, '17.1.0', '1.1.0', 'beta', publicKey)).version, '18.0.0-beta.2');
    await assert.rejects(findService(feed, '17.0.0', '1.0.3', 'stable', publicKey), /Actualiza/);
    await assert.rejects(findService(feed, '17.0.0', '1.1.0', 'stable'), /Firma/);
});

test('Desktop exige versión, firma y hash del instalador y nunca instala al cerrar', async () => {
    const name = 'Ignite-Music-Setup-1.2.0' + (process.platform === 'win32' ? '.exe' : '.AppImage');
    const meta = { target, version: '1.2.0', name, size: 20, sha512: sha512('app'), kind: 'desktop' };
    const file = { url: name, sha512: meta.sha512, size: 20 };
    const info = { tag: 'v1.2.0', version: meta.version, files: [file] };
    const client = { checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: info }) };
    const check = () => findDesktop(client, () => Response.json(signed(meta)), '1.1.0', 'stable', publicKey);
    assert.deepEqual(await check(), meta);
    assert.equal(client.autoInstallOnAppQuit, false);
    assert.equal(client.autoDownload, false);
    assert.equal(client.allowDowngrade, false);
    file.sha512 = sha512('tampered');
    await assert.rejects(check(), /firma/);
    info.tag = 'v1.2.1';
    await assert.rejects(check(), /inválida/);
});

test('descarga y valida antes de desplazar el servicio, conserva datos y restaura', async t => {
    const root = temp(t);
    const dir = path.join(root, 'fixture');
    let body;
    const engine = new UpdaterEngine(root, () => new Response(body));
    for (const entry of ['src', 'node_modules/discord.js', 'node_modules/koffi']) {
        fs.mkdirSync(path.join(dir, entry), { recursive: true });
    }
    fs.mkdirSync(path.join(engine.currentDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(engine.currentDir, 'index.js'), 'original');
    fs.writeFileSync(path.join(engine.currentDir, 'data/state'), '123');
    fs.writeFileSync(path.join(dir, '.service-manifest.json'), JSON.stringify(service));
    fs.writeFileSync(path.join(dir, 'index.js'), 'nuevo');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'musicbot', version: service.version }));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
    const file = path.join(root, 'pack.tgz');
    await tar.c({ file, cwd: dir, gzip: true }, fs.readdirSync(dir));
    body = fs.readFileSync(file);
    const meta = { ...service, size: body.length, sha512: sha512(body) };
    await assert.rejects(engine.download({ ...meta, sha512: sha512('otro') }), /Integridad/);
    await engine.download(meta);
    await assert.rejects(engine.prepare({ ...meta, commit: 'b'.repeat(40) }), /válido/);
    const counts = [];
    await engine.prepare(meta, count => counts.push(count));
    assert.equal(counts[0], 0);
    const read = name => fs.readFileSync(path.join(engine.currentDir, name), 'utf8');
    assert.equal(read('index.js'), 'original');
    await engine.activate();
    assert.equal(read('index.js'), 'nuevo');
    assert.equal(read('data/state'), '123');
    assert.ok(engine.pendingHealth);
    assert.ok(engine.hasBackup);
    assert.ok(await engine.rollback());
    assert.equal(read('index.js'), 'original');
    assert.equal(engine.pendingHealth, false);
    assert.equal(await engine.rollback(), false);
});

test('no permite reiniciar con música, en pausa o si el estado no es fiable', async () => {
    const cfg = { guildId: '12345678901234567', port: 3001, apiSecret: 'dummy' };
    const idle = { isPaused: false, isPlaying: false, hasQueue: false, queue: [], currentSong: null };
    for (const extra of [{ isPaused: true }, { isPlaying: true }, { hasQueue: true }, { queue: [{}] }]) {
        assert.equal(await isIdle(cfg, () => Response.json({ ...idle, ...extra })), false);
    }
    assert.equal(await isIdle(cfg, () => Response.error()), false);
    assert.equal(await isIdle(cfg, () => Response.json(idle)), true);
});

test('espera confirmaciones de salud y respeta la cancelación', async () => {
    let ticks = 0;
    const options = { supervisor: { getStatus: () => ({ state: 'running' }) },
        config: { port: 3001 }, cancelled: () => false, wait: async () => { ticks++; },
        fetcher: () => Response.json({ status: 'ok' }) };
    assert.equal(await validateStartup(options), true);
    assert.equal(ticks, 10);
    assert.equal(await validateStartup({ ...options, cancelled: () => true }), null);
    assert.equal(await validateStartup({ ...options, fetcher: () => Response.error() }), false);
});

test('el arranque fallido revierte y vuelve a iniciar solo la versión anterior', async () => {
    const calls = [];
    const life = lifecycle({ app: {}, supervisor: { getStatus: () => ({ state: 'crashed' }), stop: () => calls.push('stop') },
        engine: { pendingHealth: true, rollback: () => calls.push('rollback') },
        cancel: () => {}, start: () => calls.push('start') });
    life.attach({ version: '17.1.0', changed: () => calls.push('record'), notify() {}, snapshot() {} });
    await life.validate({}, () => false);
    assert.deepEqual(calls, ['stop', 'rollback', 'record', 'start']);
});

test('preferencias persistentes, sin descarga por URL arbitraria ni reinicio automático activo', async t => {
    const dataDir = temp(t);
    let state = 'running';
    const opts = { engine: new UpdaterEngine(dataDir), dataDir, notify() {}, state: () => state, isStarting: () => false };
    const manager = new UpdateManager(opts);
    manager.change({ channel: 'beta', download: false });
    assert.equal(new UpdateManager(opts).settings.channel, 'beta');
    assert.equal(new UpdateManager(opts).settings.download, false);
    await manager.apply('https://invalid.test/evil');
    assert.match(manager.message, /No se pudo/);
    manager.ready.service = true;
    manager.offers.service = service;
    assert.equal(manager.canAutoInstall(), false);
    state = 'stopped';
    assert.equal(manager.canAutoInstall(), true);
    manager.blocked = service.version;
    assert.equal(manager.canAutoInstall(), false);
    manager.change({ channel: 'stable' });
    assert.deepEqual(manager.offers, {});
});


test('si el bot arranca durante la extracción se aplaza el cambio sin detener el proceso', async () => {
    let stops = 0;
    const life = lifecycle({
        app: {}, supervisor: { getStatus: () => ({ state: 'running' }), stop: () => stops++ },
        configManager: { loadConfig: () => ({}) }, isStarting: () => false,
    });
    await assert.rejects(life.switchService(false, false), e => /al detener/.test(e.userMessage));
    assert.equal(stops, 0);
    assert.equal(life.locked, false);
});

test('se conserva la instalación al interrumpir la descarga o fallar el audio', async t => {
    const dataDir = temp(t);
    let swaps = 0;
    const engine = new UpdaterEngine(dataDir, () => new Response('incompleto'));
    const manager = new UpdateManager({ dataDir, engine, notify() {}, bundled: '17.0.0',
        switchService: () => swaps++ });
    manager.offers.service = service;
    await manager.apply('service');
    assert.equal(manager.ready.service, undefined);
    assert.equal(fs.existsSync(engine.archive), false);
    manager.ready.service = true;
    engine.prepare = async () => {};
    engine.checkAudioRuntime = async () => { throw Error('Opus'); };
    await manager.apply('service');
    assert.equal(manager.ready.service, undefined);
    assert.equal(swaps, 0);
});

test('la instalación de Desktop vuelve a comprobar el archivo después de la descarga', async t => {
    const dataDir = temp(t);
    const file = path.join(dataDir, 'installer.exe');
    fs.writeFileSync(file, 'signed');
    let installs = 0;
    const manager = new UpdateManager({ dataDir, engine: new UpdaterEngine(dataDir), notify() {},
        client: { on() {}, downloadUpdate: async () => [file] }, installDesktop: () => installs++ });
    manager.offers.desktop = { version: '1.1.1', size: 6, sha512: sha512('signed') };
    await manager.apply('desktop');
    assert.equal(installs, 0);
    fs.writeFileSync(file, 'broken');
    await manager.apply('desktop');
    assert.equal(installs, 0);
});

test('un corte entre cambios de directorio recupera la copia anterior', t => {
    const dataDir = temp(t);
    const backup = path.join(dataDir, 'service', 'backup');
    fs.mkdirSync(backup, { recursive: true });
    fs.writeFileSync(path.join(backup, 'index.js'), 'old');
    const engine = new UpdaterEngine(dataDir);
    assert.equal(fs.readFileSync(path.join(engine.currentDir, 'index.js'), 'utf8'), 'old');
});


test('una instalación beta empieza en su canal y respeta una selección estable explícita', t => {
    const dataDir = temp(t);
    const opts = { engine: new UpdaterEngine(dataDir), desktop: '1.1.1-beta.1', dataDir };
    const beta = new UpdateManager(opts);
    assert.equal(beta.settings.channel, 'beta');
    beta.change({ channel: 'stable' });
    assert.equal(new UpdateManager(opts).settings.channel, 'stable');
});

test('una actualización descargada no copia la versión incluida sobre el respaldo', async t => {
    const dataDir = temp(t);
    const engine = new UpdaterEngine(dataDir);
    const previous = '17.0.11';
    for (const [dir, version] of [[engine.currentDir, previous], [engine.stagingDir, service.version]]) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.js'), version);
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
    }
    fs.writeFileSync(path.join(engine.stagingDir, '.pending-health'), service.version);
    engine.prepare = async () => {};
    engine.checkAudioRuntime = async () => {};
    let copies = 0;
    const life = lifecycle({ app: {}, engine, supervisor: { getStatus: () => ({ state: 'stopped' }) },
        configManager: { loadConfig: () => ({}) }, isStarting: () => false, resolve: () => copies++ });
    const states = [];
    const manager = new UpdateManager({ engine, dataDir, bundled: service.version,
        notify: s => states.push(s.busy), switchService: life.switchService });
    life.attach(manager);
    manager.offers.service = service;
    manager.ready.service = true;
    const result = await manager.apply('service');
    assert.equal(copies, 0);
    assert.equal(result.service, service.version);
    assert.ok(result.pending && result.backup);
    assert.equal(result.offers.service, undefined);
    assert.equal(result.busy, '');
    assert.ok(states.some(s => s.includes('Instalando')));
    assert.equal(fs.readFileSync(path.join(engine.backupDir, 'index.js'), 'utf8'), previous);
});

test('si ya se instaló el paquete, desaparecen el aviso y el botón obsoletos', async t => {
    const dataDir = temp(t);
    const engine = new UpdaterEngine(dataDir);
    let preparations = 0;
    engine.prepare = async () => preparations++;
    const manager = new UpdateManager({ dataDir, engine, bundled: service.version, notify() {} });
    manager.offers.service = service;
    manager.ready.service = true;
    const result = await manager.apply('service');
    assert.equal(result.offers.service, undefined);
    assert.equal(manager.ready.service, undefined);
    assert.equal(preparations, 0);
    assert.equal(result.busy, '');
});

test('el inicio que completa la actualización durante la extracción no dispara otro cambio', async t => {
    const dataDir = temp(t);
    const engine = new UpdaterEngine(dataDir);
    let switches = 0;
    const manager = new UpdateManager({ dataDir, engine, bundled: '17.0.11',
        notify() {}, switchService: () => switches++ });
    engine.prepare = async () => {
        fs.mkdirSync(engine.currentDir, { recursive: true });
        fs.writeFileSync(path.join(engine.currentDir, 'package.json'), JSON.stringify(service));
    };
    manager.offers.service = service;
    manager.ready.service = true;
    const result = await manager.apply('service');
    assert.equal(result.offers.service, undefined);
    assert.equal(switches, 0);
    assert.match(result.message, /ya está instalado/);
});
