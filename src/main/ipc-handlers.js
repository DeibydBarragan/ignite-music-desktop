'use strict';

const { ipcMain, app, dialog, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { ConfigManager, generateApiSecret } = require('./config-manager');
const { parseConfigFile } = require('./config-parser');
const { AuthManager } = require('./auth-manager');
const { verifyGuildMembership } = require('./gatekeeper');
const { ProcessSupervisor } = require('./process-supervisor');
const { TunnelSupervisor } = require('./tunnel-supervisor');
const { lifecycle } = require('./update-lifecycle');
const { UpdateManager } = require('./update-manager');
const { UpdaterEngine } = require('./updater-engine');
const { SupabaseAnnouncer } = require('./supabase-announcer');

let activeSupervisor = null;
let activeTunnel = null;
let cancelStartupOperation = null;

function getEnvOverrides(config) {
    const overrides = {
        TOKEN: config.discordToken,
        DISCORD_TOKEN: config.discordToken,
        CLIENT_ID: config.clientId,
        CLIENT_SECRET: config.clientSecret,
        GUILD_ID: config.guildId,
        API_SECRET: config.apiSecret,
        PORT: String(config.port),
        API_PORT: String(config.port),
        PLAYBACK_LEVELING: String(config.playbackLeveling !== false),
        API_ENABLED: 'true',
        API_ALLOWED_ORIGINS: '*',
        AUTO_TUNNEL: 'false', // Desktop Launcher manages tunnel natively
        PUBLIC_API_URL: '', // Only Desktop knows when the tunnel URL changes.
    };
    if (config.cookiesFile) overrides.COOKIES_FILE = config.cookiesFile;
    if (config.cookiesFromBrowser) overrides.COOKIES_FROM_BROWSER = config.cookiesFromBrowser;
    if (config.supabaseUrl) overrides.SUPABASE_URL = config.supabaseUrl;
    if (config.supabaseKey) {
        overrides.SUPABASE_KEY = config.supabaseKey;
        overrides.SUPABASE_ANON_KEY = config.supabaseKey;
        overrides.SUPABASE_SERVICE_ROLE_KEY = config.supabaseKey;
    }
    if (config.voiceEnabled) {
        overrides.VOICE_ENABLED = 'true';
        if (config.groqApiKey) overrides.GROQ_API_KEY = config.groqApiKey;
    } else {
        overrides.VOICE_ENABLED = 'false';
    }
    return overrides;
}

/**
 * Resolves the ignite-music directory.
 * Prioritizes:
 * 1. userData/service/current (active updated service)
 * 2. process.resourcesPath/service/bundled (packaged app first-run initialization)
 * 3. Relative workspace development paths
 * Never hardcodes machine-specific absolute paths.
 */
function ensureFingerprintMarker(dir) {
    try {
        const marker = path.join(dir, 'node_modules', '.musicbot-installed');
        if (fs.existsSync(path.join(dir, 'node_modules'))) {
            const hash = crypto.createHash('sha256');
            for (const file of ['package.json', 'package-lock.json']) {
                const full = path.join(dir, file);
                if (fs.existsSync(full)) hash.update(fs.readFileSync(full));
            }
            fs.writeFileSync(marker, hash.digest('hex'), 'utf8');
        }
    } catch { /* ignore */ }
}

const { readServiceVersion, shouldInstallBundledService } = require('./service-version');

async function resolveServiceDir(configManager, blockedVersion) {
    const dataDir = configManager?.dataDir || (app && typeof app.getPath === 'function' ? app.getPath('userData') : path.join(process.cwd(), '.data'));
    const currentDir = path.join(dataDir, 'service', 'current');
    const resources = app?.isPackaged === false ? path.resolve(__dirname, '../../resources') : process.resourcesPath;
    const bundledDir = path.join(resources || '', 'service', 'bundled');
    if (fs.existsSync(path.join(currentDir, 'index.js'))) {
        if (fs.existsSync(path.join(bundledDir, 'index.js')) && !fs.existsSync(path.join(currentDir, '.pending-health'))
            && (!blockedVersion || readServiceVersion(bundledDir)?.version !== blockedVersion)
            && shouldInstallBundledService(currentDir, bundledDir)) {
            // Keep the old version markers until the payload has been copied.
            const markers = ['.service-manifest.json', '.snapshot-version'];
            const preserve = new Set(['.env', 'cookies.txt', 'data', 'bin', 'audio_cache', 'database', ...markers]);
            await fs.promises.cp(bundledDir, currentDir, {
                recursive: true,
                filter: (src) => !preserve.has(path.relative(bundledDir, src)),
            });
            for (const marker of markers) {
                const source = path.join(bundledDir, marker);
                if (fs.existsSync(source)) fs.copyFileSync(source, path.join(currentDir, marker));
            }
        }

        // Auto-heal: if current directory is missing node_modules or has missing critical dependencies, copy from bundled snapshot
        const currentMarker = path.join(currentDir, 'node_modules', '.musicbot-installed');
        const isNodeModulesIncomplete = !fs.existsSync(path.join(currentDir, 'node_modules')) ||
            !fs.existsSync(path.join(currentDir, 'node_modules', 'discord.js')) ||
            !fs.existsSync(path.join(currentDir, 'node_modules', 'koffi')) ||
            !fs.existsSync(path.join(currentDir, 'node_modules', '@koromix')) ||
            !fs.existsSync(currentMarker);

        const installed = readServiceVersion(currentDir);
        const bundled = readServiceVersion(bundledDir);
        const sameBuild = installed?.commit && installed.commit === bundled?.commit;
        if (isNodeModulesIncomplete && sameBuild && fs.existsSync(path.join(bundledDir, 'node_modules'))) {
            try {
                await fs.promises.cp(path.join(bundledDir, 'node_modules'), path.join(currentDir, 'node_modules'), { recursive: true });
            } catch { /* ignore */ }
        }
        ensureFingerprintMarker(currentDir);
        return currentDir;
    }


    if (fs.existsSync(path.join(bundledDir, 'index.js'))) {
        try {
            fs.mkdirSync(currentDir, { recursive: true });
            await fs.promises.cp(bundledDir, currentDir, { recursive: true });
            ensureFingerprintMarker(currentDir);
            return currentDir;
        } catch {
            throw Error('No se pudo preparar el servicio local.');
        }
    }

    const devCandidates = [
        path.resolve(__dirname, '../../../ignite-music'),
        path.resolve(__dirname, '../../../../ignite-music'),
        path.resolve(path.dirname(process.execPath), '../../../ignite-music'),
        path.resolve(path.dirname(process.execPath), '../../../../ignite-music'),
        path.resolve(process.cwd(), '../ignite-music'),
        path.resolve(process.cwd(), 'ignite-music'),
    ];

    for (const candidate of devCandidates) {
        if (candidate && fs.existsSync(path.join(candidate, 'index.js'))) {
            return candidate;
        }
    }
    return currentDir;
}

/**
 * Shuts down all active child services gracefully.
 * Used during application exit or window teardown.
 */
async function stopAllServices() {
    if (cancelStartupOperation) {
        try { await cancelStartupOperation(); } catch { /* ignore */ }
    }
    if (activeTunnel) {
        try { await activeTunnel.stop(); } catch { /* ignore */ }
    }
    if (activeSupervisor) {
        try { await activeSupervisor.stop(); } catch { /* ignore */ }
    }
}

function registerIpcHandlers(mainWindow, customConfig, customAuth, customSupervisor, customTunnel, customUpdater) {
    const configManager = customConfig || new ConfigManager();
    const authManager = customAuth || new AuthManager();
    const supervisor = customSupervisor || new ProcessSupervisor(path.join(configManager.dataDir, 'logs'));
    const tunnel = customTunnel || new TunnelSupervisor();
    const updater = customUpdater || new UpdaterEngine(configManager.dataDir);
    const announcer = new SupabaseAnnouncer();
    announcer.setConfig(configManager.loadConfig());

    activeSupervisor = supervisor;
    activeTunnel = tunnel;

    const safeSend = (ch, data) => !mainWindow.isDestroyed() && mainWindow.webContents.send(ch, data);

    const reportUpdates = require('./diagnostics').installDiagnostics({
        mainWindow, supervisor, tunnel, directory:configManager.dataDir, ipcMain, Notification, app, safeSend,
    });
    let startupPromise = null;
    let startupGeneration = 0;
    let pendingTunnelUrl = null;
    let publishedTunnelUrl = null;
    const retryDelays = [15_000, 30_000];
    const nowIso = () => new Date().toISOString();
    let startupRetryTimer = null;
    let resolveStartupRetry = null;
    const emitTunnelError = (error) => {
        const safeError = ['RATE_LIMITED', 'TIMEOUT_WAITING_FOR_TUNNEL_URL', 'CLOUDFLARED_NOT_FOUND', 'CANCELLED']
            .includes(error) ? error : 'CLOUDFLARE_START_FAILED';
        supervisor.emitLog({
            type: 'stderr',
            text: `[Tunnel] No se pudo iniciar Cloudflare: ${safeError}`,
            timestamp: nowIso(),
        });
        return safeError;
    };
    const waitForRetry = (delay, generation) => new Promise((resolve) => {
        resolveStartupRetry = resolve;
        const timer = setTimeout(() => {
            if (startupRetryTimer === timer) startupRetryTimer = null;
            resolveStartupRetry = null;
            resolve(generation === startupGeneration);
        }, delay);
        startupRetryTimer = timer;
    });

    const publishTunnelAfterApiReady = async () => {
        const url = pendingTunnelUrl || tunnel.url;
        if (!url || supervisor.getStatus()?.state !== 'running' || publishedTunnelUrl === url) return;
        pendingTunnelUrl = null;
        publishedTunnelUrl = url;
        safeSend('tunnel:status-changed', tunnel.getStatus());
        supervisor.emitLog({ type: 'stdout', text: `[Tunnel] Cloudflare tunnel activo: ${url}`, timestamp: nowIso() });
        const cfg = configManager.loadConfig();
        announcer.setConfig(cfg);
        const announced = await announcer.announce(url);
        if (publishedTunnelUrl !== url || tunnel.url !== url || supervisor.getStatus()?.state !== 'running') return;
        if (announced) {
            supervisor.emitLog({
                type: 'stdout',
                text: `[Supabase] URL pública sincronizada con el dashboard web (${url})`,
                timestamp: nowIso(),
            });
        }
        announcer.startHeartbeat(() => supervisor.getStatus()?.state === 'running' ? tunnel.url : null);
        safeSend('tunnel:url-ready', url);
    };

    const startServiceWithTunnel = async (config, serviceDir, generation = startupGeneration) => {
        if (generation !== startupGeneration) return { success: false, error: 'CANCELLED' };
        let tunnelStatus = tunnel.getStatus();
        let result = tunnelStatus.state === 'connected' && tunnelStatus.url
            ? { success: true, url: tunnelStatus.url }
            : null;

        for (let attempt = 0; !result?.success; attempt += 1) {
            if (generation !== startupGeneration) return { success: false, error: 'CANCELLED' };
            try {
                result = await tunnel.start(config.port);
            } catch {
                result = { success: false, error: 'CLOUDFLARE_START_FAILED' };
            }
            if (result?.success) break;
            if (result?.error !== 'RATE_LIMITED' || attempt >= retryDelays.length) {
                const error = emitTunnelError(result?.error);
                return { success: false, error: `TUNNEL_START_FAILED:${error}` };
            }
            supervisor.emitLog({
                type: 'stderr',
                text: `[Tunnel] Cloudflare limitó la solicitud; reintento en ${retryDelays[attempt] / 1000} s (${attempt + 1}/${retryDelays.length}).`,
                timestamp: nowIso(),
            });
            safeSend('tunnel:status-changed', { ...tunnel.getStatus(), state: 'retrying', retrySeconds: retryDelays[attempt] / 1000 });
            if (!await waitForRetry(retryDelays[attempt], generation)) return { success: false, error: 'CANCELLED' };
        }

        if (generation !== startupGeneration) return { success: false, error: 'CANCELLED' };
        pendingTunnelUrl = result.url || tunnel.url;
        publishedTunnelUrl = null;
        configManager.writeEnvFile(serviceDir, config);
        const env = getEnvOverrides(config);
        // A custom Sound endpoint must provide its own credentials.
        if (!process.env.IGNITE_SOUND_API_URL && !process.env.IGNITE_SOUND_API_SECRET) {
            Object.assign(env, configManager.soundEnvironment?.(config));
        }
        const startResult = await supervisor.start(serviceDir, env, { waitForReady: true });
        if (generation === startupGeneration && updater.pendingHealth) {
            void updates.validate(config, () => generation !== startupGeneration);
        }
        if (!startResult?.success) {
            await tunnel.stop();
            pendingTunnelUrl = null;
            return startResult;
        }
        if (supervisor.getStatus()?.state === 'running') await publishTunnelAfterApiReady();
        return startResult;
    };

    const beginServiceStartup = (config, serviceDir) => {
        if (startupPromise) return startupPromise;
        const state = supervisor.getStatus()?.state;
        if (state === 'running' || state === 'starting') {
            return Promise.resolve({ success: false, error: 'SERVICE_ALREADY_RUNNING' });
        }
        const generation = ++startupGeneration;
        startupPromise = (async () => {
            if (!serviceDir) {
                try { serviceDir = await resolveServiceDir(configManager, manager.blocked); }
                catch { return { success: false, error: 'No se pudo preparar el servicio local.' }; }
                if (manager.discardInstalledOffer()) manager.notify(manager.snapshot());
            }
            if (!fs.existsSync(path.join(serviceDir, 'index.js'))) {
                return { success: false, error: 'No se encontró el servicio de Ignite Music.' };
            }
            return startServiceWithTunnel(config, serviceDir, generation);
        })()
            .finally(() => { startupPromise = null; });
        return startupPromise;
    };

    const cancelServiceStartup = async () => {
        startupGeneration += 1;
        if (startupRetryTimer) {
            clearTimeout(startupRetryTimer);
            startupRetryTimer = null;
        }
        resolveStartupRetry?.(false);
        resolveStartupRetry = null;
        pendingTunnelUrl = null;
        publishedTunnelUrl = null;
        await tunnel.stop();
        if (startupPromise) await startupPromise;
    };
    cancelStartupOperation = cancelServiceStartup;

    supervisor.on('log', (entry) => safeSend('service:log-entry', entry));
    supervisor.on('status-changed', (s) => {
        safeSend('service:status-changed', s);
        if (s.state === 'stopped' && !app.isQuitting && !updates.locked && !updates.validating) {
            setImmediate(() => { if (!app.isQuitting) void manager.whenStopped(); });
        }
        if (s.state === 'running') void publishTunnelAfterApiReady();
        if (s.state === 'crashed' || s.state === 'stopped') void tunnel.stop();
    });
    supervisor.on('logs-cleared', () => safeSend('service:logs-cleared'));
    tunnel.on('status-changed', (s) => {
        if (s.state === 'stopped' || s.state === 'error') {
            pendingTunnelUrl = null;
            publishedTunnelUrl = null;
            announcer.clear();
        }
        safeSend('tunnel:status-changed', publicTunnelStatus(s));
    });
    tunnel.on('url-ready', (u) => {
        pendingTunnelUrl = u;
        if (supervisor.getStatus()?.state === 'running') void publishTunnelAfterApiReady();
    });

    function publicTunnelStatus(status) {
        if (status.state === 'connected' && supervisor.getStatus()?.state !== 'running') {
            return { ...status, state: 'connecting', url: null };
        }
        return status;
    }
    let extractorUpdate = null;
    const client = app.isPackaged ? require('electron-updater').autoUpdater : null;
    const isStarting = () => Boolean(startupPromise || extractorUpdate || app.isQuitting);
    const updates = lifecycle({
        app, engine: updater, supervisor, configManager, client, isStarting,
        start: beginServiceStartup, cancel: cancelServiceStartup, resolve: () => resolveServiceDir(configManager),
        confirm: async (action, running) => {
            const result = await dialog.showMessageBox(mainWindow, {
                type: 'question', buttons: ['Cancelar', 'Continuar'], cancelId: 0, defaultId: 0,
                message: action + '…',
                detail: running ? 'Se desconectará el bot de todos los servidores. Confirma que nadie esté escuchando música.'
                    : 'La configuración se conservará. ¿Quieres continuar?',
            });
            return result.response === 1;
        },
    });
    const resources = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../resources');
    const manager = new UpdateManager({
        engine: updater, client, desktop: app.getVersion(), dataDir: configManager.dataDir,
        bundled: readServiceVersion(path.join(resources, 'service', 'bundled'))?.version,
        enabled: Boolean(client), isStarting, state: () => supervisor.getStatus().state,
        notify: snapshot => {
            reportUpdates(snapshot.offers);
            safeSend('updater:status-changed', snapshot);
        },
        progress: progress => safeSend('updater:download-progress', progress),
        switchService: updates.switchService, installDesktop: updates.installDesktop,
    });
    updates.attach(manager);
    updater.on('download-progress', manager.progress);
    if (client) {
        const automatic = () => { if (!app.isQuitting && manager.settings.automatic) void manager.check(); };
        const first = setTimeout(automatic, 12000);
        const timer = setInterval(automatic, 4 * 60 * 60 * 1000);
        mainWindow.once('closed', () => { clearTimeout(first); clearInterval(timer); });
    }

    // App & Base
    ipcMain.handle('app:ping', () => 'pong');
    ipcMain.handle('app:get-info', () => ({
        name: app.getName(),
        version: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node,
    }));

    // Service Supervisor
    ipcMain.handle('service:get-status', () => supervisor.getStatus());
    ipcMain.handle('service:start', async () => {
        if (updates.locked || extractorUpdate) return { success: false, error: 'Actualización en curso.' };
        const config = configManager.loadConfig();
        if (!config.isConfigured) return { success: false, error: 'CONFIG_REQUIRED' };

        return beginServiceStartup(config);
    });

    ipcMain.handle('service:stop', async () => {
        if (updates.locked) return { success: false, error: 'Actualización en curso.' };
        await cancelServiceStartup();
        return supervisor.stop();
    });

    ipcMain.handle('service:restart', async () => {
        if (updates.locked || extractorUpdate) return { success: false, error: 'Actualización en curso.' };
        const config = configManager.loadConfig();
        await cancelServiceStartup();
        await supervisor.stop();
        if (!config?.isConfigured) return { success: false, error: 'CONFIG_REQUIRED' };
        return beginServiceStartup(config);
    });

    ipcMain.handle('service:clear-logs', () => {
        supervisor.clearLogs();
        return { success: true };
    });

    // Cloudflare Tunnel
    ipcMain.handle('tunnel:get-status', () => publicTunnelStatus(tunnel.getStatus()));
    ipcMain.handle('tunnel:start', (_e, port) => tunnel.start(port));
    ipcMain.handle('tunnel:stop', () => tunnel.stop());

    // Configuration
    ipcMain.handle('config:get', () => configManager.loadConfig());
    ipcMain.handle('config:save', (_e, cfg) => {
        announcer.setConfig(cfg);
        return configManager.saveConfig(cfg);
    });
    ipcMain.handle('config:generate-secret', () => generateApiSecret());
    ipcMain.handle('config:select-cookies-file', async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
            title: 'Seleccionar archivo de cookies (cookies.txt)',
            filters: [
                { name: 'Archivos de cookies (*.txt)', extensions: ['txt'] },
                { name: 'Todos los archivos', extensions: ['*'] },
            ],
            properties: ['openFile'],
        });
        if (canceled || !filePaths || filePaths.length === 0) return { canceled: true };
        return { canceled: false, filePath: filePaths[0], filename: path.basename(filePaths[0]) };
    });

    ipcMain.handle('config:save-cookies-file', async (_e, { filePath, content }) => {
        if (content !== undefined) {
            return configManager.saveCookiesFile(content, true);
        }
        return configManager.saveCookiesFile(filePath, false);
    });

    ipcMain.handle('config:remove-cookies-file', () => {
        return configManager.removeCookiesFile();
    });

    ipcMain.handle('config:get-cookies-status', () => {
        return configManager.getCookiesStatus();
    });

    ipcMain.handle('config:parse-content', (_e, { content, filename }) => {
        return parseConfigFile(content, filename);
    });

    ipcMain.handle('config:import-file', async () => {
        const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
            title: 'Importar configuración (.env o .json)',
            filters: [
                { name: 'Archivos de configuración (.env, .json)', extensions: ['env', 'json', 'local'] },
                { name: 'Todos los archivos', extensions: ['*'] },
            ],
            properties: ['openFile'],
        });

        if (canceled || !filePaths || filePaths.length === 0) {
            return { canceled: true };
        }

        const selectedPath = filePaths[0];
        try {
            const content = fs.readFileSync(selectedPath, 'utf8');
            const parsed = parseConfigFile(content, path.basename(selectedPath));
            return { ...parsed, filename: path.basename(selectedPath) };
        } catch (err) {
            return { success: false, error: `No se pudo leer el archivo: ${err.message}` };
        }
    });

    // Auth & Gatekeeper
    ipcMain.handle('auth:login', async () => {
        const config = configManager.loadConfig();
        if (!config.clientId || !config.clientSecret) {
            return { success: false, error: 'CONFIG_REQUIRED' };
        }
        const authResult = await authManager.startOAuthFlow(config.clientId, config.clientSecret);
        if (!authResult.success) return authResult;

        const membership = await verifyGuildMembership(config.discordToken, config.guildId, authResult.user.id);
        return { success: true, user: authResult.user, membership };
    });

    ipcMain.handle('auth:logout', () => {
        authManager.clearSession();
        return { success: true };
    });

    ipcMain.handle('auth:get-current-user', () => {
        const session = authManager.loadSession();
        return session ? session.user : null;
    });

    ipcMain.handle('auth:check-membership', async () => {
        const session = authManager.loadSession();
        if (!session?.user) return { isMember: false, error: 'NOT_AUTHENTICATED' };
        const config = configManager.loadConfig();
        return verifyGuildMembership(config.discordToken, config.guildId, session.user.id);
    });

    // Updater & Audio Extractors
    ipcMain.handle('updater:get', () => manager.snapshot());
    ipcMain.handle('updater:settings', (_e, settings) => manager.change(settings));
    ipcMain.handle('updater:check', () => manager.check(true));
    ipcMain.handle('updater:apply', (_e, kind) => manager.apply(kind));
    ipcMain.handle('updater:rollback', () => manager.rollback());
    ipcMain.handle('updater:update-extractors', () => {
        if (updates.locked || updates.validating || startupPromise || supervisor.getStatus()?.state === 'starting') {
            return { success: false, error: 'Espera a que termine el inicio del bot.' };
        }
        extractorUpdate ??= resolveServiceDir(configManager, manager.blocked)
            .then(dir => updater.updateYtDlp(dir))
            .catch(() => ({ success: false, error: 'No se pudo preparar la actualización de yt-dlp.' }))
            .finally(() => { extractorUpdate = null; });
        return extractorUpdate;
    });

    // Window controls
    ipcMain.on('window:minimize', () => !mainWindow.isDestroyed() && mainWindow.minimize());
    ipcMain.on('window:maximize', () => {
        if (!mainWindow.isDestroyed()) {
            mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
        }
    });
    ipcMain.on('window:close', () => !mainWindow.isDestroyed() && mainWindow.close());
    ipcMain.handle('window:confirm-close', async () => {
        app.isQuitting = true;
        await stopAllServices();
        if (!mainWindow.isDestroyed()) {
            mainWindow.destroy();
        }
        app.quit();
        return { success: true };
    });
    ipcMain.on('window:minimize-to-tray', () => {
        if (!mainWindow.isDestroyed()) {
            mainWindow.hide();
        }
    });
}

function isServiceActive() {
    if (!activeSupervisor) return false;
    const state = activeSupervisor.getStatus()?.state;
    return state === 'running' || state === 'starting';
}

module.exports = {
    registerIpcHandlers,
    resolveServiceDir,
    stopAllServices,
    isServiceActive,
};

