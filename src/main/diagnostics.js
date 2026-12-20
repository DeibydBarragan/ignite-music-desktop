'use strict';

const sampler = require('./resource-sampler');
const { createAlerts } = require('./desktop-alerts');

const providers = ['youtube','spotify','soundcloud','other'];
const duration = value => Number.isFinite(value) && value >= 0 && value < 86400000 ? Math.round(value) : null;
const db = value => Number.isFinite(value) && value <= 0 && value >= -120 ? value : null;

class Monitor {
    constructor(notify, now = Date.now) {
        this.notify = notify;
        this.now = now;
        this.reset();
    }

    reset() {
        this.gateways = new Map();
        this.history = [];
        this.streak = 0;
        this.audio = null;
        this.totals = { cuts:0, attempts:0, recoveries:0, errors:{} };
    }

    accept({ igniteMonitor: event, shard } = {}) {
        if (!event || !Number.isInteger(shard) || shard < 0 || shard > 65535) return;
        const source = providers.includes(event.source) ? event.source : 'other';
        if (event.type === 'gateway' && typeof event.connected === 'boolean') {
            const prior = this.gateways.get(shard);
            if (prior?.connected && !event.connected) this.notify('disconnect');
            if (prior && !prior.connected && event.connected) this.notify('recovered');
            this.gateways.set(shard, { connected:event.connected, ping:duration(event.ping), at:this.now() });
        } else if (event.type === 'cut') {
            this.totals.cuts++;
            if (event.attempting === true) this.totals.attempts++;
        } else if (event.type === 'failure') {
            const { errors } = this.totals;
            errors[source] = (errors[source] || 0) + 1;
            this.notify('error');
        } else if (event.type === 'playing') {
            if (event.recovered === true) {
                this.totals.recoveries++;
                this.notify('recovered');
            }
            this.audio = {
                source, at:this.now(), firstMs:duration(event.firstMs), gapMs:duration(event.gapMs),
                ffmpegMs:duration(event.ffmpegMs), resolveMs:duration(event.resolveMs),
                peak:db(event.peak), rms:db(event.rms), silent:event.silent === true,
                leveling:typeof event.leveling === 'boolean' ? event.leveling : null,
            };
        }
    }

    sample(resources, api) {
        const at = this.now();
        const pings = [];
        for (const gateway of this.gateways.values()) {
            if (gateway.connected && at - gateway.at > 16000) {
                gateway.connected = false;
                this.notify('disconnect');
            }
            if (gateway.connected && gateway.ping !== null) pings.push(gateway.ping);
        }
        const discord = pings.length ? Math.max(...pings) : null;
        this.history.push({ at, cpu:null, memory:null, ffmpeg:null, ytdlp:null, ...resources, api, discord });
        this.history = this.history.filter(row => at - row.at <= 60000).slice(-13);
        this.streak = resources?.cpu >= 80 || resources?.memory >= 1536 ? this.streak + 1 : 0;
        if (this.streak === 3) this.notify('resources');
    }
}

function installDiagnostics({ mainWindow, supervisor, tunnel, directory, ipcMain, Notification, app, safeSend }) {
    const supported = process.platform === 'win32' && !!Notification?.isSupported?.();
    const alerts = createAlerts(directory, body => {
        if (!supported || app.isQuitting) return;
        const toast = new Notification({title:'Ignite Music', body, silent:true});
        toast.on('click', () => {
            if (mainWindow.isDestroyed()) return;
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
        });
        toast.show();
    });
    const monitor = new Monitor(alerts.notify);
    let previous, timer, generation = 0, pending = false, lost = false, tunnelLost = false;
    let state = supervisor.getStatus().state;
    function snapshot() {
        return { state, history:monitor.history, audio:monitor.audio, totals:monitor.totals,
            settings:{...alerts.settings}, supported, leveling:supervisor.getStatus().playbackLeveling ?? null };
    }
    const emit = () => safeSend('diagnostics:changed', snapshot());
    async function tick() {
        if (pending || state !== 'running') return;
        const current = generation;
        const { pid } = supervisor.getStatus();
        pending = true;
        try {
            const [rows, latency] = await Promise.all([
                sampler.processes().catch(() => []), sampler.ping(supervisor.apiPort).catch(() => null),
            ]);
            if (generation !== current || pid !== supervisor.getStatus().pid) return;
            previous = sampler.sample(rows, pid, previous, performance.now());
            monitor.sample(previous?.values, latency);
            emit();
        } finally { pending = false; }
    }
    supervisor.on('diagnostic', message => {
        if (state !== 'running' && state !== 'starting') return;
        monitor.accept(message);
        if (message?.igniteMonitor?.type !== 'gateway') emit();
    });
    supervisor.on('status-changed', status => {
        generation++;
        clearInterval(timer);
        previous = null;
        const before = state;
        state = status.state;
        if (state === 'starting') monitor.reset();
        if (state === 'running') {
            alerts.notify(lost ? 'recovered' : 'started');
            lost = false;
            timer = setInterval(tick, 5000);
            timer.unref();
            void tick();
        } else if (state === 'crashed' || (state === 'stopped' && before === 'running')) {
            lost = true;
            alerts.notify(state === 'crashed' ? 'error' : 'disconnect');
        }
        emit();
    });
    tunnel.on('status-changed', status => {
        if (['error','retrying'].includes(status.state) && !tunnelLost) {
            tunnelLost = true;
            alerts.notify('tunnel');
        } else if (status.state === 'connected' && tunnelLost) {
            tunnelLost = false;
            alerts.notify('recovered');
        } else if (status.state === 'stopped') tunnelLost = false;
    });
    mainWindow.once('closed', () => { generation++; clearInterval(timer); });
    ipcMain.handle('diagnostics:get', snapshot);
    ipcMain.handle('diagnostics:change', async (_event, key, enabled) => {
        await alerts.change(key, enabled);
        emit();
        return snapshot();
    });
    return offers => {
        const versions = Object.values(offers || {}).map(item => item.version).sort();
        if (versions.length) alerts.notify('update', versions.join('/'));
    };
}

module.exports = { Monitor, installDiagnostics };
