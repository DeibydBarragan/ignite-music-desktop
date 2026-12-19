'use strict';

const crypto = require('node:crypto');
const semver = require('semver');
const keys = require('./update-keys.json');

const repositories = {
    service: 'DeibydBarragan/ignite-music',
    desktop: 'DeibydBarragan/ignite-music-desktop',
};
const target = process.platform + '-' + process.arch;
const versionPattern = /^\d+\.\d+\.\d+(-beta\.\d+)?$/;

function allowed(version, channel) {
    return typeof version === 'string' && versionPattern.test(version) && semver.valid(version)
        && (!semver.prerelease(version) || channel === 'beta');
}
function isNewerVersion(current, candidate) {
    return !!(semver.valid(current) && semver.valid(candidate) && semver.gt(candidate, current));
}
function tagFor(kind, version) {
    return (kind === 'service' ? 'service-v' : 'v') + version;
}
function asset(kind, version, name) {
    return 'https://github.com/' + repositories[kind] + '/releases/download/' + tagFor(kind, version) + '/' + name;
}
async function readJson(fetcher, url) {
    const res = await fetcher(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'IgniteMusic-Desktop' } });
    if (!res.ok) throw Error('HTTP ' + res.status);
    return res.json();
}
async function manifest(fetcher, kind, version, publicKey = keys[kind]) {
    const envelope = await readJson(fetcher, asset(kind, version, kind + '-' + target + '.json'));
    const { data, signature } = envelope;
    const fail = () => { throw Error('Firma o manifiesto de actualización inválido.'); };
    if (typeof data !== 'string' || data.length > 8192 || typeof signature !== 'string'
        || !crypto.verify(null, Buffer.from(data), publicKey, Buffer.from(signature, 'base64'))) fail();
    const meta = JSON.parse(data);
    const name = kind === 'service' ? 'service-' + target + '.tar.gz'
        : 'Ignite-Music-Setup-' + version + (process.platform === 'win32' ? '.exe' : '.AppImage');
    if (meta.version !== version || meta.kind !== kind || meta.target !== target || meta.name !== name
        || !Number.isSafeInteger(meta.size) || meta.size < 1 || meta.size > 512 * 1024 * 1024
        || !/^[A-Za-z0-9+/]{86}==$/.test(meta.sha512)) fail();
    if (kind === 'service' && (!/^[a-f0-9]{40}$/.test(meta.commit) || !semver.valid(meta.minDesktop)
        || meta.repository !== repositories.service)) fail();
    return meta;
}
async function findService(fetcher, current, desktop, channel, publicKey) {
    if (!semver.valid(current)) throw Error('Versión local desconocida.');
    const releases = await readJson(fetcher, 'https://api.github.com/repos/' + repositories.service + '/releases?per_page=100');
    const versions = releases.filter(r => !r.draft && r.tag_name?.startsWith('service-v')
        && (channel === 'beta' || !r.prerelease))
        .map(r => r.tag_name.slice('service-v'.length))
        .filter(v => allowed(v, channel) && isNewerVersion(current, v)).sort(semver.rcompare);
    if (!versions.length) return null;
    const meta = await manifest(fetcher, 'service', versions[0], publicKey);
    const minimum = channel === 'beta' && !semver.prerelease(meta.minDesktop) ? meta.minDesktop + '-0' : meta.minDesktop;
    if (semver.lt(desktop, minimum)) throw Error('Actualiza Desktop a ' + meta.minDesktop + ' o posterior.');
    return meta;
}

async function findDesktop(client, fetcher, current, channel, publicKey) {
    client.autoDownload = false;
    client.autoInstallOnAppQuit = false;
    client.channel = channel === 'beta' ? 'beta' : 'latest';
    client.allowPrerelease = channel === 'beta';
    client.allowDowngrade = false;
    const result = await client.checkForUpdates();
    if (!result) throw Error('Actualizador de Desktop no disponible.');
    if (!result.isUpdateAvailable) return null;
    const info = result.updateInfo;
    if (!allowed(info.version, channel) || !isNewerVersion(current, info.version)
        || info.tag !== tagFor('desktop', info.version)) throw Error('Versión de Desktop inválida.');
    const meta = await manifest(fetcher, 'desktop', info.version, publicKey);
    const file = info.files?.[0];
    if (info.files?.length !== 1 || info.packages || file.url !== meta.name
        || file.sha512 !== meta.sha512 || file.size !== meta.size) throw Error('El instalador no coincide con la firma.');
    return meta;
}

module.exports = { target, asset, findDesktop, findService, isNewerVersion };
