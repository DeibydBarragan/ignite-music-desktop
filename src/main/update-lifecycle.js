'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function fail(userMessage) {
    throw Object.assign(Error(userMessage), { userMessage });
}

async function localApi(config, route, fetcher = globalThis.fetch) {
    const port = Number(config.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const res = await fetcher('http://127.0.0.1:' + port + '/api/v1/' + route, {
        redirect: 'error', signal: AbortSignal.timeout(3000),
        headers: route === 'health' ? {} : { Authorization: 'Bearer ' + config.apiSecret },
    });
    return res.ok ? res.json() : null;
}

async function isIdle(config, fetcher) {
    try {
        if (!/^\d{17,20}$/.test(config.guildId)) return false;
        const player = await localApi(config, 'guilds/' + config.guildId + '/player', fetcher);
        return player?.hasQueue === false && player.isPlaying === false && player.isPaused === false
            && player.currentSong === null && player.queue?.length === 0;
    } catch { return false; }
}

// Validar el proceso que acabamos de lanzar, incluso si la instalación se hizo
// con el bot detenido o si se cerró Desktop antes del primer inicio.
async function validateStartup({ supervisor, config, cancelled, fetcher, wait = delay }) {
    let healthy = 0;
    for (let n = 0; n < 60; ++n) {
        if (cancelled()) return null;
        const { state } = supervisor.getStatus();
        if (state !== 'starting' && state !== 'running') return false;
        if (state === 'running') {
            try {
                const info = await localApi(config, 'health', fetcher);
                healthy = info?.status === 'ok' ? healthy + 1 : 0;
                if (healthy >= 11) return true;
            } catch { healthy = 0; }
        }
        await wait(1000);
    }
    return false;
}

function lifecycle({ app, engine, supervisor, configManager, cancel, start, isStarting, confirm, resolve, client }) {
    let switching = false;
    let validating = false;
    let manager;

    async function stop() {
        await cancel();
        await supervisor.stop();
        if (supervisor.getStatus().pid) fail('Espera a que el servicio termine de cerrarse.');
    }

    async function guard(action, operation, allowRunning = true) {
        if (switching || validating || isStarting()) fail('Espera a que termine la operación en curso.');
        switching = true;
        try {
            const state = supervisor.getStatus().state;
            const running = state === 'running';
            if (!['stopped', 'crashed', 'running'].includes(state)) fail('El servicio está cambiando de estado.');
            const config = configManager.loadConfig();
            if (running && !allowRunning) fail('Actualización lista. Se aplicará al detener el servicio.');
            if (running || action !== 'Actualizar el servicio') {
                if (!await confirm(action, running)) return;
            }
            if (app.isQuitting) return;
            if (running && !await isIdle(config)) fail('Hay música en la cola o no se pudo comprobar. Detén el bot para continuar.');
            if (app.isQuitting || supervisor.getStatus().state !== state) return;
            if (running) await stop();
            if (supervisor.getStatus().pid) fail('El proceso todavía está activo.');
            try {
                await operation(config);
            } finally {
                if (running && !app.isQuitting && !app.installingUpdate) {
                    const result = await start(config, engine.currentDir);
                    if (!result?.success) fail('No se pudo iniciar el servicio. Revisa el registro.');
                }
            }
        } finally { switching = false; }
    }

    async function validate(config, cancelled) {
        if (!engine.pendingHealth || validating) return;
        validating = true;
        try {
            const ok = await validateStartup({ supervisor, config, cancelled });
            if (cancelled() || app.isQuitting || ok === null) return;
            if (ok && supervisor.getStatus().state === 'running') {
                engine.confirm();
                manager.record('Servicio ' + manager.version + ' validado.');
            } else {
                await stop();
                const previous = manager.version;
                if (!await engine.rollback()) fail('No se encontró el respaldo del servicio.');
                manager.changed(true, previous);
                if (!app.isQuitting) await start(config, engine.currentDir);
            }
        } catch {
            manager.message = 'No se pudo validar o recuperar el servicio. Revisa el registro.';
        } finally {
            validating = false;
            manager.notify(manager.snapshot());
        }
    }

    return {
        attach(value) { manager = value; },
        validate,
        get locked() { return switching; },
        get validating() { return validating; },
        switchService(rollback, manual) {
            return guard(rollback ? 'Restaurar el servicio' : 'Actualizar el servicio', async () => {
                const previous = manager.version;
                if (rollback) {
                    if (!await engine.rollback()) fail('Sin respaldo disponible.');
                } else {
                    // Only bootstrap an absent installation. Resolving an existing one
                    // here would copy the bundled service over the rollback target.
                    if (!fs.existsSync(path.join(engine.currentDir, 'index.js'))) await resolve();
                    if (previous !== manager.version) fail('La versión local cambió. Vuelve a buscar actualizaciones.');
                    await engine.activate();
                }
                manager.changed(rollback, previous);
            }, rollback || manual);
        },
        installDesktop() {
            return guard('Reiniciar y actualizar Desktop', async () => {
                await cancel();
                manager.record('Instalación solicitada de Desktop ' + manager.offers.desktop.version + '.');
                app.installingUpdate = true;
                app.isQuitting = true;
                const reset = () => { app.isQuitting = false; app.installingUpdate = false; };
                client.once('error', reset);
                try { client.quitAndInstall(false, true); }
                catch (error) { reset(); throw error; }
            });
        },
    };
}

module.exports = { isIdle, validateStartup, lifecycle };
