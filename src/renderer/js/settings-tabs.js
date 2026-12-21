'use strict';

export function initSettingsTabs(modal, close) {
    const byId = id => document.getElementById(id);
    const tabs = [...modal.querySelectorAll('[role="tab"]')];
    const body = modal.querySelector('.modal-body');
    let active;
    let dirty = false;
    let configured;

    function footer() {
        const immediate = ['tab-notifications', 'tab-updates'].includes(active.id);
        const closeOnly = immediate && !dirty;
        byId('btnSaveSettings').hidden = closeOnly;
        byId('btnCancelSettings').textContent = closeOnly ? 'Cerrar' : configured ? 'Cancelar' : 'Volver al asistente';
        byId('settingsHint').textContent = immediate
            ? (dirty ? 'Otros ajustes tienen cambios pendientes.' : 'Estas preferencias se guardan al instante.')
            : (dirty ? 'Cambios pendientes de guardar.' : '');
    }

    function select(tab) {
        active = tab;
        for (const item of tabs) {
            item.setAttribute('aria-selected', String(item === tab));
            item.tabIndex = item === tab ? 0 : -1;
            byId(item.getAttribute('aria-controls')).hidden = item !== tab;
        }
        body.scrollTop = 0;
        footer();
        tab.focus();
    }

    function changed() {
        dirty = true;
        footer();
    }
    byId('settingsForm').addEventListener('input', changed);
    tabs.forEach((tab, i) => {
        tab.addEventListener('click', () => select(tab));
        tab.addEventListener('keydown', event => {
            const index = { ArrowLeft:i - 1, ArrowRight:i + 1, Home:0, End:tabs.length - 1 }[event.key];
            if (!Number.isInteger(index)) return;
            event.preventDefault();
            select(tabs[(index + tabs.length) % tabs.length]);
        });
    });
    modal.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
        if (event.key !== 'Tab') return;
        const fields = [...modal.querySelectorAll('button, input, select, summary, a[href]')]
            .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
        const edge = event.shiftKey ? fields[0] : fields.at(-1);
        if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? fields.at(-1) : fields[0]).focus();
        }
    });

    return {
        changed,
        open(isConfigured, section) {
            dirty = false;
            configured = isConfigured;
            select(byId('tab-' + (section || (configured ? 'playback' : 'connections'))));
        },
        connections() { select(byId('tab-connections')); },
    };
}
