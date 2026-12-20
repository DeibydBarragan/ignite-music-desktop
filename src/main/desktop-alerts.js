'use strict';

const fs = require('node:fs');
const path = require('node:path');

const defaults = Object.freeze({
    started: true, error: true, disconnect: true, recovered: true,
    update: true, tunnel: true, resources: true,
});
const messages = {
    started: 'El servicio está en línea.',
    error: 'Se produjo un error en el bot. Revisa los registros del servicio.',
    disconnect: 'Se perdió la conexión del servicio o de Discord.',
    recovered: 'Se ha recuperado la conexión o la reproducción.',
    update: 'Hay una actualización disponible en Configuración.',
    tunnel: 'El túnel de Cloudflare perdió la conexión.',
    resources: 'El servicio mantiene un uso alto de CPU o memoria.',
};

function read(file) {
    const values = { ...defaults };
    try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const key of Object.keys(values)) {
            if (typeof saved[key] === 'boolean') values[key] = saved[key];
        }
    } catch { /* Usar la configuración inicial. */ }
    return values;
}

function createAlerts(directory, show, now = Date.now) {
    const file = path.join(directory, 'notifications.json');
    const settings = read(file);
    const sent = new Map();
    let writing = Promise.resolve();
    function change(key, value) {
        if (typeof key !== 'string' || !Object.hasOwn(defaults, key) || typeof value !== 'boolean') {
            throw new TypeError('Preferencia de notificación no válida.');
        }
        const task = writing.then(async () => {
            const next = { ...settings, [key]:value };
            await fs.promises.writeFile(file + '.tmp', JSON.stringify(next), {mode:0o600});
            await fs.promises.rename(file + '.tmp', file);
            settings[key] = value;
            return { ...settings };
        });
        writing = task.catch(() => {});
        return task;
    }
    function notify(key, detail = '') {
        if (!settings[key] || !Object.hasOwn(defaults, key)) return;
        const at = now();
        const cooldown = key === 'resources' ? 600000 : key === 'update' ? 14400000 : 60000;
        const previous = sent.get(key);
        if (previous && previous.detail === detail && at - previous.at < cooldown) return;
        sent.set(key, { at, detail });
        try { show(messages[key]); } catch { /* La sesión puede tener avisos deshabilitados. */ }
    }
    return { settings, change, notify };
}

module.exports = { createAlerts, defaults };
