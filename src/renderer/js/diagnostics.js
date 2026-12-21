'use strict';

const names = { youtube:'YouTube', spotify:'Spotify', soundcloud:'SoundCloud', other:'Otros' };
const categories = {
    started:'Servicio iniciado', error:'Error del bot', disconnect:'Desconexión inesperada',
    recovered:'Recuperación completada', update:'Actualización disponible',
    tunnel:'Fallo del túnel', resources:'Consumo alto de recursos',
};
const states = { running:'En línea', starting:'Iniciando', stopped:'Detenido', stopping:'Deteniendo', crashed:'Error' };
const get = id => document.getElementById(id);
const value = (n, unit = '') => Number.isFinite(n) ? n.toLocaleString('es', {maximumFractionDigits:1}) + unit : '—';
const ms = n => value(n, ' ms');

function rows(el, items, summary = false) {
    el.replaceChildren(...items.map(([label, text]) => {
        const row = document.createElement('div');
        const name = document.createElement(summary ? 'span' : 'dt');
        const reading = document.createElement(summary ? 'strong' : 'dd');
        name.textContent = label;
        reading.textContent = text;
        row.append(name, reading);
        return row;
    }));
}

function chart(svg, history) {
    const {width, height} = svg.viewBox.baseVal;
    const last = history.at(-1)?.at;
    let path = '', pen = 'M';
    for (const item of history) {
        if (item.cpu === null) { pen = 'M'; continue; }
        const x = width * (1 - (last - item.at) / 60000);
        const y = 2 + (height - 4) * (1 - item.cpu / 100);
        path += pen + x + ' ' + y + ' ';
        pen = 'L';
    }
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '2');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('fill', 'none');
    svg.replaceChildren(line);
}

function render(snapshot) {
    const { state, history, totals, audio, settings, supported, leveling } = snapshot;
    const active = state === 'running';
    const sample = active ? history.at(-1) : null;
    const status = get('monitorStatus');
    status.textContent = states[state] || 'Sin datos';
    status.classList.toggle('pill-status-online', active);
    status.classList.toggle('pill-status-offline', !active);
    status.dataset.state = state;
    const summary = [
        ['CPU', value(sample?.cpu, ' %')], ['RAM', value(sample?.memory, ' MiB')],
        ['FFmpeg', value(sample?.ffmpeg)], ['yt-dlp', value(sample?.ytdlp)],
        ['API local', ms(sample?.api)], ['Discord', ms(sample?.discord)],
    ];
    const errors = Object.values(totals.errors).reduce((sum, n) => sum + n, 0);
    const available = !!audio || totals.cuts > 0 || errors > 0;
    const overview = [
        summary[0], ['Primer audio local', ms(audio?.firstMs)],
        ['Cortes', available ? value(totals.cuts) : '—'], ['Errores', available ? value(errors) : '—'],
    ];
    rows(get('monitorStats'), overview, true);
    rows(get('monitorOverview'), overview, true);
    rows(get('monitorSummary'), summary.slice(1), true);
    chart(get('monitorLine'), active ? history : []);
    chart(get('monitorChart'), active ? history : []);
    const values = history.map(row => row.cpu).filter(Number.isFinite);
    get('monitorRange').textContent = active && values.length
        ? 'CPU · máximo ' + value(Math.max(...values), ' %') : 'CPU · esperando muestras';
    get('monitorSubtitle').textContent = active ? 'Muestreo cada 5 s · las lecturas pendientes aparecen con un guion.'
        : status.textContent + ' · se muestra el último resumen disponible.';
    get('monitorTrack').textContent = audio
        ? 'Último inicio · ' + names[audio.source] + ' · ' + new Date(audio.at).toLocaleTimeString('es')
        : 'Sin datos de reproducción.';
    const level = audio?.leveling ?? leveling;
    const db = n => audio?.silent ? 'Silencio' : value(n, ' dBFS');
    rows(get('monitorAudio'), [
        ['Resolución de fuente', ms(audio?.resolveMs)], ['FFmpeg hasta PCM', ms(audio?.ffmpegMs)],
        ['Primer audio desde la solicitud', ms(audio?.firstMs)], ['Entre canciones', ms(audio?.gapMs)],
        ['Pico inicial', db(audio?.peak)], ['Nivel medio RMS', db(audio?.rms)],
        [audio ? 'Normalización aplicada' : 'Normalización configurada', level == null ? '—' : level ? 'Sí' : 'No'],
    ]);
    rows(get('monitorEvents'), [
        ['Cortes detectados', available ? totals.cuts : '—'],
        ['Recuperaciones / intentos', available ? totals.recoveries + ' / ' + totals.attempts : '—'],
        ...Object.entries(names).map(([key,name]) => ['Errores · ' + name, available ? totals.errors[key] || 0 : '—']),
    ]);
    get('monitorSupport').textContent = supported ? 'Elige qué avisos recibir en este equipo.' :
        'Este equipo no admite avisos nativos. Puedes guardar las preferencias.';
    for (const [key, enabled] of Object.entries(settings)) {
        const input = get('alert-' + key);
        if (input && !input.disabled) input.checked = enabled;
    }
}

export function initDiagnostics(openSettings) {
    const api = window.igniteLauncher;
    if (!api?.getDiagnostics) return;
    const dialog = get('monitorDialog');
    get('openMonitor').addEventListener('click', () => dialog.showModal());
    const preferences = get('monitorPreferences');
    preferences.addEventListener('click', () => {
        const scroll = dialog.scrollTop;
        dialog.close();
        openSettings('notifications', () => {
            dialog.showModal();
            dialog.scrollTop = scroll;
            preferences.focus({ preventScroll:true });
        });
    });
    for (const [key, label] of Object.entries(categories)) {
        const row = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.id = 'alert-' + key;
        input.addEventListener('change', async () => {
            input.disabled = true;
            try {
                const snapshot = await api.changeNotification(key, input.checked);
                input.checked = snapshot.settings[key];
                get('monitorFeedback').textContent = 'Preferencia guardada.';
            } catch {
                input.checked = !input.checked;
                get('monitorFeedback').textContent = 'No se pudo guardar el cambio.';
            } finally { input.disabled = false; }
        });
        input.setAttribute('role', 'switch');
        const toggle = document.createElement('span');
        toggle.className = 'glass-switch';
        const slider = document.createElement('span');
        slider.className = 'switch-slider';
        toggle.append(input, slider);
        row.append(label, toggle);
        get('monitorAlerts').append(row);
    }
    api.onDiagnostics(render);
    void api.getDiagnostics().then(render).catch(() => {
        get('monitorStatus').textContent = 'Sin datos';
    });
}
