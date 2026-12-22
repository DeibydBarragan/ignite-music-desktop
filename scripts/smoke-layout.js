'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

module.exports = async window => {
    const view = window.webContents;
    view.setBackgroundThrottling(false);
    const run = code => view.executeJavaScript('(() => {const el = id => document.getElementById(id); ' + code + '})()');
    const click = id => run("el('" + id + "').focus(); el('" + id + "').click()");
    const key = name => run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'" + name + "'}))");
    const focus = () => run('return document.activeElement.id');
    const visible = async id => {
        const result = await run(`
            const target = el('${id}');
            target.scrollIntoView({block:'nearest'});
            const r = target.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1 &&
                target.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        `);
        assert.ok(result, 'Control oculto: ' + id);
    };
    const capture = async name => {
        const dir = process.env.IGNITE_SMOKE_DIR;
        if (!dir) return;
        await wait(120);
        await run('return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
        await fs.mkdir(dir, { recursive:true });
        const image = await view.capturePage();
        await fs.writeFile(path.join(dir, name + '.png'), image.toPNG());
    };
    await view.insertCSS('*, *::before, *::after { transition:none !important; animation:none !important; }');
    // Solo se cambia la presentación de la ventana oculta, sin iniciar el bot ni autenticar.
    await run(`
        el('monitorDialog').close();
        el('onboardingModal').style.display = el('loginView').style.display = 'none';
        el('dashboardView').style.display = el('userBadge').style.display = 'flex';
        el('userName').textContent = 'Prueba local';
        el('userAvatar').src = 'assets/icon.png';
    `);
    view.send('service:status-changed', { state:'running', uptime:127, playbackLeveling:true });
    view.send('tunnel:status-changed', { state:'connected', url:'https://prueba.invalid' });
    const base = await run('return window.igniteLauncher.getUpdates()');
    const versions = { ...base, desktop:'1.1.2-beta.2', service:'17.0.11', bundled:'17.0.11', offers:{} };
    view.send('updater:status-changed', versions);
    const checkLogScroll = async () => {
        const metrics = await run(`
            const main = document.querySelector('.main-container');
            const log = el('logContainer');
            const sidebar = document.querySelector('.sidebar-vitals-panel');
            const toolbar = document.querySelector('.terminal-header');
            const top = toolbar.getBoundingClientRect().top;
            log.scrollTop = 0;
            log.scrollTop = 120;
            return {
                lines:log.childElementCount, offset:log.scrollTop, height:log.clientHeight,
                sidebar:sidebar.scrollHeight - sidebar.clientHeight,
                overflow:main.scrollHeight - main.clientHeight,
                outer:document.documentElement.scrollHeight - innerHeight,
                fixed:toolbar.getBoundingClientRect().top === top && main.scrollTop === 0,
            };
        `);
        console.log('Desplazamiento', metrics);
        assert.equal(metrics.lines, 250);
        assert.equal(metrics.offset, 120);
        assert.ok(metrics.height >= 100 && metrics.fixed && metrics.overflow <= 1 && metrics.outer <= 1 && metrics.sidebar <= 1);
    };
    for (let i = 1; i <= 250; i++) {
        view.send('service:log-entry', {type:'stdout',timestamp:'2026-12-21T12:00:00Z',
            text: 'Registro de prueba ' + i + ' · ' + 'audio'.repeat(36)});
    }
    for (const [width, height, theme] of [[980,750,'dark'],[880,640,'light']]) {
        window.setSize(width,height);
        await run("document.documentElement.dataset.theme = '" + theme + "'");
        await wait(100);
        console.log('Ventana', window.getSize(), await run('return [innerWidth,innerHeight,devicePixelRatio]'));
        for (const id of ['btnOpenSettings','appVersion','btnCopyLogs','logContainer','openMonitor']) await visible(id);
        assert.ok(await run("return document.querySelector('.main-container').scrollTop === 0"), 'Diagnóstico bajo el pliegue');
        await checkLogScroll();
        await capture(theme + '-panel');
        view.send('updater:status-changed', { ...versions, offers:{service:{version:'17.0.12', ready:true}} });
        await wait(80);
        await checkLogScroll();
        await capture(theme + '-banner');
        view.send('updater:status-changed', versions);
        await wait(80);
        assert.ok(await run(`
            const filter = document.querySelector('[data-filter="stderr"]');
            filter.click();
            const selected = filter.getAttribute('aria-pressed') === 'true';
            document.querySelector('[data-filter="all"]').click();
            return selected;
        `));
        await click('btnOpenSettings');
        assert.equal(await focus(), 'tab-playback');
        await visible('checkboxPlaybackLeveling');
        assert.ok(await run("return el('playbackLevelingStatus').textContent.includes('Activa en el servicio')"));
        await capture(theme + '-ajustes');
        await key('ArrowRight');
        assert.equal(await focus(), 'tab-connections');
        await visible('inputSupabaseKey');
        await key('Home');
        await click('checkboxPlaybackLeveling');
        assert.ok(await run("return el('playbackLevelingStatus').classList.contains('pending')"));
        await click('tab-updates');
        await visible('btnSaveSettings');
        await key('Escape');
        assert.equal(await focus(), 'btnOpenSettings');
        assert.ok(await run("return el('checkboxPlaybackLeveling').checked"), 'Cancelar debe descartar el borrador');
        await click('openMonitor');
        await visible('monitorPreferences');
        await capture(theme + '-monitor');
        await click('monitorPreferences');
        assert.equal(await focus(), 'tab-notifications');
        assert.ok(await run("return el('btnSaveSettings').hidden"));
        await capture(theme + '-avisos');
        await visible('alert-resources');
        const changed = await run(`return (async () => {
            const input = el('alert-resources');
            const before = input.checked;
            input.click();
            while (input.disabled) await new Promise(resolve => setTimeout(resolve, 10));
            const snapshot = await window.igniteLauncher.getDiagnostics();
            return snapshot.settings.resources !== before;
        })()`);
        assert.ok(changed, 'Guardar la notificación en el perfil temporal');
        await key('Escape');
        assert.equal(await focus(), 'monitorPreferences');
        assert.ok(await run("return el('monitorDialog').open"));
        await run("el('monitorDialog').close()");
        await click('appVersion');
        assert.equal(await focus(), 'tab-updates');
        const offer = { version:'17.0.12', ready:false };
        view.send('updater:status-changed', { ...versions, offers:{service:offer}, busy:'Descargando el servicio…' });
        view.send('updater:download-progress', { kind:'service', percent:47 });
        await wait(60);
        await visible('desktopVersion');
        assert.ok(await run("const body = document.querySelector('#settingsModal .modal-body'); return body.scrollWidth <= body.clientWidth"));
        await visible('serviceProgress');
        assert.ok(await run(`return el('serviceVersion').textContent === '17.0.11'
            && el('serviceOffer').textContent.includes('17.0.12') && el('serviceProgress').value === 47
            && el('serviceAction').disabled`));
        await capture(theme + '-versiones');
        view.send('updater:status-changed', versions);
        await wait(60);
        assert.ok(await run("return el('serviceProgress').hidden"));
        await key('Escape');
        assert.equal(await focus(), 'appVersion');
    }
    for (const [service, tunnel, bot, link] of [
        ['running','error','En Línea','Error en túnel'],
        ['stopped','stopped','Detenido','Inactivo'],
        ['starting','connecting','Iniciando','Conectando'],
        ['crashed','stopped','Error','Inactivo'],
    ]) {
        view.send('service:status-changed', { state:service });
        view.send('tunnel:status-changed', { state:tunnel });
        await wait(80);
        const result = await run("return [el('botStatusLabel').textContent,el('tunnelStatusLabel').textContent]");
        assert.ok(result[0].includes(bot) && result[1].includes(link), result.join(' · '));
    }
    assert.equal(window.isVisible(), false);
    console.log('Panel, monitor, ajustes, teclado, versiones y estados verificados.');
};
