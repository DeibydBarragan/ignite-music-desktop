'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async (app, window) => {
    const fail = err => { console.error(err); app.exit(1); };
    const timeout = setTimeout(() => fail('Tiempo de inicio agotado'), 75000);
    try {
        const view = window.webContents;
        view.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']}, (_details, callback) => callback({cancel:true}));
        // Simula un perfil configurado sin leer ni escribir credenciales.
        const { ipcMain } = require('electron');
        ipcMain.removeHandler('config:get');
        ipcMain.handle('config:get', () => ({ isConfigured:true, playbackLeveling:true }));
        ipcMain.removeHandler('service:get-status');
        ipcMain.handle('service:get-status', () => ({ state:'running', playbackLeveling:true }));
        await window.loadFile(path.join(__dirname, '../src/renderer/index.html'));
        assert.equal(window.isVisible(), false);
        const result = await view.executeJavaScript(`(async () => {
            const api = window.igniteLauncher;
            const get = id => document.getElementById(id);
            while (get('monitorAlerts').children.length !== 7) await new Promise(resolve => setTimeout(resolve,50));
            get('openMonitor').click();
            const snapshot = await api.changeNotification('started',false);
            return { open:get('monitorDialog').open, toggles:get('monitorAlerts').children.length,
                state:snapshot.state, saved:!snapshot.settings.started, isolated:typeof require === 'undefined' };
        })()`);
        assert.deepEqual(result, {open:true,toggles:7,state:'stopped',saved:true,isolated:true});
        const base = await view.executeJavaScript('window.igniteLauncher.getDiagnostics()');
        view.send('diagnostics:changed', {
            ...base, state:'running',
            history:[{at:1000,cpu:22},{at:6000,cpu:28,api:13,discord:71,ffmpeg:1,ytdlp:0,memory:300}],
            audio:{at:Date.now(),source:'youtube',firstMs:245,ffmpegMs:35,peak:-3,rms:-14,leveling:true},
        });
        for (const theme of ['dark','light']) {
            const check = await view.executeJavaScript(`(async () => {
                document.documentElement.dataset.theme = '${theme}';
                await new Promise(resolve => setTimeout(resolve, 80));
                const dialog = document.getElementById('monitorDialog');
                return dialog.scrollWidth <= dialog.clientWidth && dialog.textContent.includes('245 ms')
                    && !!document.querySelector('#monitorChart path')?.getAttribute('d');
            })()`);
            assert.ok(check, theme);
        }
        console.log('Diagnóstico verificado en ambos temas, IPC aislado y siete preferencias.');
        await require('./smoke-layout')(window);
        clearTimeout(timeout);
        app.exit(0);
    } catch (error) { fail(error); }
};
