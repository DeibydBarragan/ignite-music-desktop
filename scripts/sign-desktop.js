'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { version } = require('../package.json');
const keys = require('../src/main/update-keys.json');
const target = process.platform + '-' + process.arch;
const ext = process.platform === 'win32' ? '.exe' : '.AppImage';
if (process.env.GITHUB_REF_NAME !== 'v' + version || !/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(version)) {
    throw Error('La etiqueta debe coincidir con v' + version);
}
const name = 'Ignite-Music-Setup-' + version + ext;
const output = process.env.IGNITE_RELEASE_DIR || 'dist';
const file = output + '/' + name;
const suffix = process.platform === 'win32' ? '.yml' : '-linux.yml';
const channel = version.includes('-beta.') ? 'beta' : 'latest';
const metadata = output + '/' + channel + suffix;
if (channel === 'beta' && !fs.existsSync(metadata)) fs.copyFileSync(output + '/latest' + suffix, metadata);
const info = fs.readFileSync(metadata, 'utf8');
if (!info.includes('version: ' + version) || !info.includes('url: ' + name)) {
    throw Error('Los metadatos de electron-updater no corresponden al instalador.');
}
const key = crypto.createPrivateKey({
    key: Buffer.from(process.env.IGNITE_SIGNING_KEY.trim(), 'base64'), format: 'der', type: 'pkcs8',
});
const data = JSON.stringify({
    kind: 'desktop', version, target, name, size: fs.statSync(file).size,
    sha512: crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64'),
});
const signature = crypto.sign(null, Buffer.from(data), key);
if (!crypto.verify(null, Buffer.from(data), keys.desktop, signature)) throw Error('La clave no coincide con Desktop.');
if (!info.includes('sha512: ' + JSON.parse(data).sha512)) throw Error('Hash del instalador incorrecto.');
fs.writeFileSync(output + '/desktop-' + target + '.json', JSON.stringify({ data, signature: signature.toString('base64') }));
