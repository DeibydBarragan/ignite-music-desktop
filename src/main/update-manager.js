'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { findService, findDesktop, isNewerVersion } = require('./update-feed');
const { verifyFile } = require('./updater-engine');
const { readServiceVersion, compareVersions } = require('./service-version');

const defaults = { channel: 'stable', automatic: true, download: true, installStopped: true };
const kinds = ['desktop', 'service'];

function preferences(input) {
    const result = { ...defaults };
    if (input?.channel === 'beta') result.channel = 'beta';
    for (const k of ['automatic', 'download', 'installStopped']) {
        if (typeof input?.[k] === 'boolean') result[k] = input[k];
    }
    return result;
}

class UpdateManager {
    constructor(options) {
        Object.assign(this, options);
        this.file = path.join(this.dataDir, 'updates.json');
        let saved;
        try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* primera ejecución */ }
        this.settings = preferences(saved?.settings ?? { channel: this.desktop?.includes('-beta.') ? 'beta' : 'stable' });
        this.history = Array.isArray(saved?.history) ? saved.history.slice(0, 12) : [];
        this.blocked = saved?.blocked;
        this.lastCheck = saved?.lastCheck;
        this.offers = {};
        this.ready = {};
        this.errors = {};
        this.busy = '';
        this.client?.on('error', () => {}); // Se gestionan los rechazos de cada operación.
        this.client?.on('download-progress', p => this.progress({ kind: 'desktop', percent: Math.floor(p.percent) }));
    }

    save() {
        const { settings, history, blocked, lastCheck } = this;
        fs.writeFileSync(this.file + '.tmp', JSON.stringify({ settings, history, blocked, lastCheck }));
        fs.renameSync(this.file + '.tmp', this.file);
    }

    record(message) {
        this.history = [{ message, date: Date.now() }, ...this.history].slice(0, 12);
        this.message = message;
        this.save();
    }

    get version() {
        return readServiceVersion(this.engine.currentDir)?.version || this.bundled;
    }

    discardInstalledOffer() {
        const offer = this.offers.service;
        if (!offer) return false;
        const installed = this.version;
        const order = compareVersions(installed, offer.version);
        if (order === null || order < 0) return false;
        delete this.offers.service;
        delete this.ready.service;
        delete this.errors.service;
        this.message = 'El servicio ' + installed + ' ya está instalado.';
        return true;
    }

    snapshot() {
        this.discardInstalledOffer();
        const { settings, history, lastCheck, busy, message, errors, bundled, desktop } = this;
        return { settings, history, lastCheck, busy, message, errors, bundled, desktop,
            service: this.version, backup: this.engine.hasBackup, pending: this.engine.pendingHealth,
            offers: Object.fromEntries(kinds.filter(k => this.offers[k]).map(k =>
                [k, { version: this.offers[k].version, ready: !!this.ready[k] }])),
        };
    }

    async run(label, operation) {
        if (this.busy) return this.snapshot();
        this.busy = label;
        this.message = '';
        this.notify(this.snapshot());
        try {
            await operation();
        } catch (err) {
            this.message = err.userMessage || 'No se pudo completar la operación. Revisa la conexión, la firma y los archivos.';
        } finally {
            this.busy = '';
            this.notify(this.snapshot());
        }
        return this.snapshot();
    }

    change(input) {
        if (this.busy) return this.snapshot();
        const next = preferences(input);
        if (next.channel !== this.settings.channel) {
            this.offers = {};
            this.ready = {};
            this.errors = {};
            this.lastCheck = null;
        }
        this.settings = next;
        this.save();
        return this.snapshot();
    }

    check(manual = false) {
        return this.run('Buscando actualizaciones…', async () => {
            if (!this.enabled) return this.message = 'Las actualizaciones se comprueban en la aplicación instalada.';
            const { channel, download } = this.settings;
            this.errors = {};
            await Promise.all(kinds.map(async kind => {
                try {
                    const meta = kind === 'desktop'
                        ? await findDesktop(this.client, this.engine.fetch, this.desktop, channel)
                        : await findService(this.engine.fetch, this.version, this.desktop, channel);
                    if (this.offers[kind]?.sha512 !== meta?.sha512 || this.offers[kind]?.version !== meta?.version) delete this.ready[kind];
                    this.offers[kind] = meta;
                } catch (err) {
                    delete this.offers[kind];
                    delete this.ready[kind];
                    const label = kind === 'desktop' ? 'Desktop' : 'Servicio';
                    this.errors[kind] = err.message?.startsWith('Actualiza Desktop a ') ? err.message
                        : label + ' no pudo comprobar la versión o su firma.';
                }
            }));
            this.lastCheck = Date.now();
            this.save();
            this.discardInstalledOffer();
            if (download) {
                for (const kind of kinds) {
                    if (!this.offers[kind] || this.ready[kind]) continue;
                    if (kind === 'service' && this.offers.service.version === this.blocked) continue;
                    try { await this.download(kind); }
                    catch { this.errors[kind] = 'Descarga o verificación fallida. Vuelve a intentarlo.'; }
                }
            }
            if (this.canAutoInstall()) await this.installService();
            else if (manual && !kinds.some(k => this.offers[k] || this.errors[k])) this.message = 'Todo está actualizado.';
        });
    }

    canAutoInstall() {
        this.discardInstalledOffer();
        return this.settings.installStopped && this.ready.service && !this.engine.pendingHealth
            && this.offers.service?.version !== this.blocked && this.state() === 'stopped' && !this.isStarting();
    }

    whenStopped() {
        if (!this.busy && this.canAutoInstall()) return this.run('Actualizando el servicio…', () => this.installService());
    }

    async download(kind) {
        const meta = this.offers[kind];
        this.busy = kind === 'desktop' ? 'Descargando Desktop…' : 'Descargando el servicio…';
        this.notify(this.snapshot());
        if (this.offers[kind] !== meta) return;
        if (kind === 'service') {
            await this.engine.download(meta);
            if (this.offers.service === meta) this.ready.service = true;
        } else {
            const [installer] = await this.client.downloadUpdate();
            await verifyFile(installer, meta);
            this.ready.desktop = installer;
        }
        delete this.errors[kind];
    }

    apply(kind) {
        return this.run('Preparando actualización…', async () => {
            if (kind === 'service' && !this.offers.service && this.version) {
                this.message = 'No hay una actualización del servicio pendiente.';
                return;
            }
            if (!kinds.includes(kind) || !this.offers[kind]) throw Error('INVALID_OFFER');
            if (!this.ready[kind]) {
                await this.download(kind);
                if (kind === 'service' && this.canAutoInstall()) await this.installService();
                return;
            }
            if (kind === 'service') return this.installService(true);
            await verifyFile(this.ready.desktop, this.offers.desktop);
            await this.installDesktop();
        });
    }

    async installService(manual = false) {
        if (this.discardInstalledOffer() || !this.offers.service) return;
        const meta = this.offers.service;
        if (!isNewerVersion(this.version, meta.version) || this.engine.pendingHealth) {
            return this.message = 'Inicia el servicio para validar la versión instalada.';
        }
        this.busy = 'Verificando el paquete del servicio…';
        this.notify(this.snapshot());
        try {
            await this.engine.prepare(meta, files => {
                if (this.offers.service !== meta) return;
                this.busy = files ? 'Extrayendo el servicio · ' + files + ' archivos…' : 'Extrayendo el servicio…';
                this.notify(this.snapshot());
            });
            if (this.discardInstalledOffer() || this.offers.service !== meta) return;
            this.busy = 'Comprobando los componentes de audio…';
            this.notify(this.snapshot());
            await this.engine.checkAudioRuntime();
        } catch (err) {
            delete this.ready.service;
            throw err;
        }
        if (this.discardInstalledOffer() || this.offers.service !== meta) return;
        this.busy = 'Instalando el servicio ' + meta.version + '…';
        this.notify(this.snapshot());
        await this.switchService(false, manual);
    }

    rollback() {
        return this.run('Restaurando el servicio…', async () => {
            if (!this.engine.hasBackup) throw Error('NO_BACKUP');
            await this.switchService(true);
        });
    }

    changed(rollback, previous) {
        this.blocked = rollback ? previous : null;
        delete this.offers.service;
        delete this.ready.service;
        this.record((rollback ? 'Servicio restaurado a ' : 'Servicio instalado ') + this.version
            + (rollback ? '.' : '. Se validará al arrancar.'));
    }
}

module.exports = { UpdateManager, preferences };
