'use strict';

const { app, BrowserWindow, shell } = require('electron');

const PRODUCTION_PANEL_URL = 'https://ignite-frontend-wine.vercel.app/';

function resolvePanelUrl(raw = process.env.IGNITE_FRONTEND_URL || (app.isPackaged ? PRODUCTION_PANEL_URL : 'http://localhost:3000')) {
    let url;
    try { url = new URL(raw); } catch { throw new Error('IGNITE_FRONTEND_URL no es una URL válida.'); }
    const local = ['localhost', '127.0.0.1'].includes(url.hostname) && url.protocol === 'http:';
    if (!local && url.protocol !== 'https:') throw new Error('El panel de producción debe usar HTTPS.');
    if (url.username || url.password) throw new Error('La URL del panel no puede incluir credenciales.');
    return url;
}

function openWebPanel(parentWindow, rawUrl) {
    const target = resolvePanelUrl(rawUrl);
    const panel = new BrowserWindow({
        width: 1280,
        height: 860,
        minWidth: 900,
        minHeight: 640,
        parent: parentWindow,
        show: false,
        backgroundColor: '#141415',
        title: 'Ignite Music · Panel',
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            spellcheck: false,
        },
    });
    const allowedOrigin = target.origin;
    panel.webContents.setWindowOpenHandler(({ url }) => {
        try {
            const destination = new URL(url);
            if (destination.protocol === 'https:') shell.openExternal(destination.href);
        } catch { /* Ignore malformed external links. */ }
        return { action: 'deny' };
    });
    panel.webContents.on('will-navigate', (event, destination) => {
        try {
            if (new URL(destination).origin !== allowedOrigin) event.preventDefault();
        } catch { event.preventDefault(); }
    });
    panel.once('ready-to-show', () => panel.show());
    panel.loadURL(target.href).catch(() => {
        if (!panel.isDestroyed()) panel.webContents.loadURL('about:blank');
    });
    return panel;
}

module.exports = { PRODUCTION_PANEL_URL, resolvePanelUrl, openWebPanel };
