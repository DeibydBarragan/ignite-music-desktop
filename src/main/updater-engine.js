'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { EventEmitter } = require('node:events');
const { pipeline } = require('node:stream/promises');
const tar = require('tar');
const { resolveNodeBinary } = require('./process-supervisor');
const { readServiceVersion } = require('./service-version');
const { asset, isNewerVersion } = require('./update-feed');

const mutable = ['data', 'bin', 'cookies.txt', '.env', 'database', 'audio_cache'];
const pending = '.pending-health';

async function preserveState(from, to) {
    for (const entry of mutable) {
        const file = path.join(from, entry);
        const dest = path.join(to, entry);
        await fs.promises.rm(dest, { recursive: true, force: true });
        if (fs.existsSync(file)) await fs.promises.cp(file, dest, { recursive: true, verbatimSymlinks: true });
    }
}

async function verifyFile(file, meta) {
    if (fs.statSync(file).size !== meta.size) throw Error('Descarga incompleta.');
    const hash = crypto.createHash('sha512');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    if (hash.digest('base64') !== meta.sha512) throw Error('Integridad del archivo incorrecta.');
}

class UpdaterEngine extends EventEmitter {
    constructor(dataDir, fetcher = globalThis.fetch) {
        super();
        this.fetch = fetcher;
        this.serviceDir = path.join(dataDir, 'service');
        this.currentDir = path.join(this.serviceDir, 'current');
        this.backupDir = path.join(this.serviceDir, 'backup');
        this.stagingDir = path.join(this.serviceDir, 'staging');
        this.failedDir = path.join(this.serviceDir, 'failed');
        this.archive = path.join(this.serviceDir, 'download.tar.gz');
        // Reparar un corte de alimentación entre los dos cambios de nombre.
        if (!fs.existsSync(this.currentDir)) {
            const previous = [this.backupDir, this.failedDir].find(dir => fs.existsSync(path.join(dir, 'index.js')));
            if (previous) fs.renameSync(previous, this.currentDir);
        }
    }

    get pendingHealth() { return fs.existsSync(path.join(this.currentDir, pending)); }
    get hasBackup() { return fs.existsSync(path.join(this.backupDir, 'index.js')); }
    confirm() { fs.rmSync(path.join(this.currentDir, pending), { force: true }); }

    async download(meta) {
        fs.mkdirSync(this.serviceDir, { recursive: true });
        const res = await this.fetch(asset('service', meta.version, meta.name), {
            signal: AbortSignal.timeout(600000), headers: { 'User-Agent': 'IgniteMusic-Desktop' },
        });
        if (!res.ok || !res.body) throw Error('No se pudo descargar el servicio.');
        let transferred = 0;
        let last = -1;
        const self = this;
        try {
            await pipeline(res.body, async function* (source) {
                for await (const chunk of source) {
                    transferred += chunk.length;
                    if (transferred > meta.size) throw Error('Descarga demasiado grande.');
                    const percent = Math.floor(transferred * 100 / meta.size);
                    if (percent !== last) self.emit('download-progress', { kind: 'service', percent });
                    last = percent;
                    yield chunk;
                }
            }, fs.createWriteStream(this.archive));
            await verifyFile(this.archive, meta);
        } catch (error) {
            fs.rmSync(this.archive, { force: true });
            throw error;
        }
    }

    async prepare(meta, onExtract) {
        await verifyFile(this.archive, meta);
        await fs.promises.rm(this.stagingDir, { recursive: true, force: true });
        fs.mkdirSync(this.stagingDir);
        let files = 0;
        onExtract?.(files);
        let invalid = false;
        let bytes = 0;
        await tar.x({
            file: this.archive, cwd: this.stagingDir, strict: true, preserveOwner: false,
            filter(name, entry) {
                bytes += entry.size;
                const parts = name.replace(/\/$/, '').split('/');
                if (bytes > 2 ** 31 || !['Directory', 'File', 'OldFile'].includes(entry.type)
                    || /[\\:]/.test(name) || parts.some(p => !p || p === '.' || p === '..')
                    || mutable.includes(parts[0])) invalid = true;
                if (!invalid && entry.type !== 'Directory' && ++files % 500 === 0) onExtract?.(files);
                return !invalid;
            },
        });
        const revision = readServiceVersion(this.stagingDir);
        const pkg = JSON.parse(fs.readFileSync(path.join(this.stagingDir, 'package.json'), 'utf8'));
        if (invalid || meta.version !== revision?.version || revision.commit !== meta.commit
            || pkg.version !== meta.version || pkg.name !== 'musicbot'
            || ['index.js', 'src', 'node_modules/discord.js', 'node_modules/koffi'].some(
                f => !fs.existsSync(path.join(this.stagingDir, f)))) throw Error('El paquete del servicio no es válido.');
        const hash = crypto.createHash('sha256');
        for (const f of ['package.json', 'package-lock.json']) hash.update(fs.readFileSync(path.join(this.stagingDir, f)));
        fs.writeFileSync(path.join(this.stagingDir, 'node_modules/.musicbot-installed'), hash.digest('hex'));
        fs.writeFileSync(path.join(this.stagingDir, pending), meta.version);
    }

    async checkAudioRuntime() {
        // El proceso debe terminar antes del cambio de carpetas. Windows bloquea
        // los módulos nativos mientras sigan cargados.
        const probe = "require('@discordjs/opus'); require('koffi'); require('node:fs').accessSync(require('ffmpeg-static'));";
        await promisify(execFile)(resolveNodeBinary(), ['-e', probe], {
            cwd: this.stagingDir, timeout: 30000, windowsHide: true,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        });
    }

    async activate() {
        if (this.pendingHealth || !fs.existsSync(path.join(this.currentDir, 'index.js'))
            || !fs.existsSync(path.join(this.stagingDir, pending))) throw Error('Falta validar el servicio instalado.');
        await preserveState(this.currentDir, this.stagingDir);
        await fs.promises.rm(this.backupDir, { recursive: true, force: true });
        fs.renameSync(this.currentDir, this.backupDir);
        try {
            fs.renameSync(this.stagingDir, this.currentDir);
        } catch (error) {
            fs.renameSync(this.backupDir, this.currentDir);
            throw error;
        }
    }

    async rollback() {
        if (!this.hasBackup) return false;
        await fs.promises.rm(this.failedDir, { recursive: true, force: true });
        if (!this.pendingHealth) await preserveState(this.currentDir, this.backupDir);
        fs.renameSync(this.currentDir, this.failedDir);
        try {
            fs.renameSync(this.backupDir, this.currentDir);
        } catch (error) {
            fs.renameSync(this.failedDir, this.currentDir);
            throw error;
        }
        // La restauración ya terminó. Un bloqueo temporal del antivirus no debe
        // impedir el reinicio. Se volverá a limpiar antes de la próxima reversión.
        try { await fs.promises.rm(this.failedDir, { recursive: true, force: true }); } catch { /* limpieza diferida */ }
        return true;
    }

    // Use the service's own staged installer and version probe. A standalone
    // executable in the launcher's bin/ is never read by the playback service.
    async updateYtDlp(serviceDir = this.currentDir) {
        const installer = './src/core/binaries/installers/ytdlp.js';
        if (!fs.existsSync(path.join(serviceDir, installer))) {
            return { success: false, error: 'Esta versión del bot no incluye el instalador de yt-dlp.' };
        }
        const script = `
            const { installYtDlp } = require('./src/core/binaries/installers/ytdlp.js');
            installYtDlp().then(version => process.stdout.write('INSTALLED=' + version + '\\n'))
                .catch(() => { process.exitCode = 1; });
        `;
        try {
            const { stdout } = await promisify(execFile)(resolveNodeBinary(), ['-e', script], {
                cwd: serviceDir,
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
                windowsHide: true,
                timeout: 180_000,
            });
            const version = stdout.match(/^INSTALLED=([\w.-]+)$/m)?.[1];
            if (version) return { success: true, version };
        } catch { /* Do not forward download logs or environment details to the UI. */ }
        return { success: false, error: 'No se pudo instalar o verificar yt-dlp. Inténtalo de nuevo cuando no haya descargas activas.' };
    }
}

module.exports = { UpdaterEngine, verifyFile, isNewerVersion };
