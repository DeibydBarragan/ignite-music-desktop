'use strict';

export function initPlaybackSetting(launcher) {
    const toggle = document.getElementById('checkboxPlaybackLeveling');
    const message = document.getElementById('playbackLevelingStatus');
    let saved = true;
    let status;
    let revision = 0;

    function render() {
        const changed = toggle.checked !== saved;
        const active = status?.playbackLeveling;
        const action = toggle.checked ? 'activarla' : 'desactivarla';
        const running = status?.state === 'running' && typeof active === 'boolean';
        const needsRestart = running && active !== toggle.checked;
        message.classList.toggle('pending', changed || needsRestart);
        if (needsRestart) {
            const now = active ? 'Activa ahora.' : 'Desactivada ahora.';
            const next = changed ? 'Guarda y reinicia' : 'Reinicia';
            message.textContent = `${now} ${next} el servicio para ${action}.`;
        } else if (changed) {
            message.textContent = running
                ? 'Guarda para mantener el ajuste actual del servicio.'
                : 'Guarda el cambio para el próximo inicio del servicio.';
        } else if (running) {
            message.textContent = active ? 'Activa en el servicio.' : 'Desactivada en el servicio.';
        } else if (status?.state === 'starting') {
            message.textContent = 'El servicio está iniciando…';
        } else if (status?.state === 'stopped' || status?.state === 'crashed') {
            message.textContent = toggle.checked ? 'Se activará al iniciar el servicio.' : 'El servicio se iniciará sin normalización.';
        } else {
            message.textContent = 'Los cambios se aplican al iniciar el servicio.';
        }
    }

    toggle.addEventListener('change', render);
    launcher.onStatusChange(next => {
        revision++;
        status = next;
        render();
    });

    return {
        async open() {
            toggle.checked = saved;
            render();
            const request = ++revision;
            const current = await launcher.getStatus().catch(() => null);
            if (request !== revision) return;
            status = current;
            render();
        },
        load(value, imported) {
            toggle.checked = value !== false;
            if (!imported) saved = toggle.checked;
            render();
        },
        get value() { return toggle.checked; },
    };
}
