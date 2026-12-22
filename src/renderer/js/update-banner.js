'use strict';

export function initUpdateBanner() {
    const api = window.igniteLauncher;
    const el = id => document.getElementById(id);
    const fields = { automatic: 'otaAutomatic', download: 'otaDownload', installStopped: 'otaInstall' };
    const labels = { desktop: 'Desktop', service: 'Servicio' };
    const btnUpdateExtractors = el('btnUpdateExtractors');
    const maintenanceStatusLabel = el('maintenanceStatusLabel');
    let dismissed = '';
    let current = '';
    let versions = {};
    let key = '';

    function render(state) {
        versions = state.offers;
        const { settings, offers, busy, message, errors, history, lastCheck, pending } = state;
        for (const [field, id] of Object.entries(fields)) el(id).checked = settings[field];
        el('otaChannel').value = settings.channel;
        el('otaRollback').hidden = !state.backup;
        el('otaLast').textContent = lastCheck ? 'Última consulta · ' + new Date(lastCheck).toLocaleString('es') : 'Sin consultas recientes';
        el('otaBundled').textContent = 'Incluido en Desktop · ' + (state.bundled || '—');
        el('otaHistory').textContent = history.map(h => new Date(h.date).toLocaleDateString('es') + ' · ' + h.message).join('\n')
            || 'Sin actualizaciones registradas.';
        const issues = Object.values(errors);
        el('otaStatus').textContent = busy || [message, ...issues, pending && 'Validación pendiente al iniciar el bot.'].filter(Boolean).join(' ');
        el('otaStatus').dataset.error = String(issues.length > 0);
        for (const control of document.querySelectorAll('.ota button, .ota input, .ota select')) control.disabled = !!busy;
        for (const kind of Object.keys(labels)) {
            const offer = offers[kind];
            el(kind + 'Version').textContent = state[kind] || '—';
        const detail = el(kind + 'Offer');
        detail.hidden = !offer;
        detail.textContent = offer ? (offer.ready ? 'Lista para instalar' : 'Disponible') + ' · ' + offer.version : '';
        const progress = el(kind + 'Progress');
        if (!busy || offer?.ready) progress.hidden = true;
            const btn = el(kind + 'Action');
            btn.hidden = !offer;
            btn.textContent = !offer?.ready ? 'Descargar' : kind === 'desktop' ? 'Reiniciar y actualizar' : 'Instalar servicio';
            if (kind === 'service' && pending) btn.disabled = true;
        }
        current = offers.desktop ? 'desktop' : offers.service && !pending ? 'service' : '';
        const offer = offers[current];
        key = offer ? current + offer.version + offer.ready : message || '';
        const banner = el('updateBanner');
        const alert = message && (offer || /restaurado|recuperar|cola|no se pudo/i.test(message));
        banner.style.display = key !== dismissed && (current || alert) ? 'flex' : 'none';
        el('updateBannerTitle').textContent = offer ? labels[current] + ' ' + offer.version : 'Actualizaciones';
        el('updateBannerSubtitle').textContent = busy || (alert && message) || (offer?.ready
            ? 'Descarga verificada. Puedes instalarla ahora o más tarde.' : 'Hay una nueva versión disponible.');
        el('btnApplyUpdate').style.display = current ? '' : 'none';
        el('btnApplyUpdate').disabled = !!busy;
        if (current) el('btnApplyUpdate').textContent = busy ? 'En curso…' : el(current + 'Action').textContent;
    }

    async function run(promise) {
        try { render(await promise); }
        catch { el('otaStatus').textContent = 'No se pudo contactar con el actualizador.'; }
    }

    for (const kind of Object.keys(labels)) {
        el(kind + 'Action').onclick = () => run(api.applyUpdate(kind));
    }
    el('btnApplyUpdate').onclick = () => run(api.applyUpdate(current));
    el('btnDismissUpdate').onclick = () => { dismissed = key; el('updateBanner').style.display = 'none'; };
    el('btnCheckUpdates').onclick = () => { dismissed = ''; return run(api.checkForUpdates()); };
    el('otaRollback').onclick = () => run(api.rollbackUpdate());
    for (const id of ['otaChannel', ...Object.values(fields)]) {
        el(id).onchange = async () => {
            const next = { channel: el('otaChannel').value };
            for (const [field, input] of Object.entries(fields)) next[field] = el(input).checked;
            await run(api.setUpdateSettings(next));
            if (id === 'otaChannel' && next.automatic) await run(api.checkForUpdates());
        };
    }
    api.onUpdaterStatus(render);
    api.onUpdateProgress(({ kind, percent }) => {
        if (!Object.hasOwn(labels, kind)) return;
        const progress = el(kind + 'Progress');
        progress.hidden = false;
        const known = Number.isFinite(percent);
        if (known) progress.value = percent;
        else progress.removeAttribute('value');
        const text = 'Descargando ' + labels[kind] + (known ? ' · ' + Math.round(progress.value) + ' %' : '…');
        if (versions[kind]) el(kind + 'Offer').textContent = versions[kind].version + ' · ' + text;
        el('otaStatus').textContent = text;
        el('updateBannerSubtitle').textContent = text;
    });
    void run(api.getUpdates());

    // Audio extractors (yt-dlp) updater
    if (btnUpdateExtractors) {
        btnUpdateExtractors.addEventListener('click', async () => {
            btnUpdateExtractors.disabled = true;
            if (maintenanceStatusLabel) {
                maintenanceStatusLabel.textContent = 'Descargando última versión de yt-dlp...';
                maintenanceStatusLabel.style.color = 'var(--foreground)';
            }

            try {
                const res = await window.igniteLauncher.updateAudioExtractors();
                if (res.success) {
                    if (maintenanceStatusLabel) {
                        maintenanceStatusLabel.textContent = `¡yt-dlp actualizado con éxito (${res.version})!`;
                        maintenanceStatusLabel.style.color = 'var(--status-online)';
                    }
                } else {
                    if (maintenanceStatusLabel) {
                        maintenanceStatusLabel.textContent = `Fallo al actualizar: ${res.error || 'Desconocido'}`;
                        maintenanceStatusLabel.style.color = 'var(--status-danger)';
                    }
                }
            } catch (err) {
                if (maintenanceStatusLabel) {
                    maintenanceStatusLabel.textContent = `Error: ${err.message}`;
                    maintenanceStatusLabel.style.color = 'var(--status-danger)';
                }
            } finally {
                btnUpdateExtractors.disabled = false;
            }
        });
    }
}
