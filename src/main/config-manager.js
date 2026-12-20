'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { DEFAULT_CONFIG, validateConfig, generateApiSecret } = require('./config-schema');

class ConfigManager {
    /**
     * @param {string} [customDataDir] Optional custom directory for testing
     */
    constructor(customDataDir) {
        this.dataDir = customDataDir || (app && typeof app.getPath === 'function' ? app.getPath('userData') : path.join(process.cwd(), '.data'));
        this.configFile = path.join(this.dataDir, 'launcher-config.json');
        this.ensureDir();
    }

    ensureDir() {
        if (!fs.existsSync(this.dataDir)) {
            fs.mkdirSync(this.dataDir, { recursive: true });
        }
    }

    /** Encrypts sensitive string using safeStorage if available. */
    encryptField(plainText) {
        if (!plainText) return '';
        try {
            if (safeStorage?.isEncryptionAvailable?.()) {
                const encrypted = safeStorage.encryptString(plainText);
                return `enc:safe:${encrypted.toString('base64')}`;
            }
        } catch { /* Fall back to protected encoding below */ }
        const b64 = Buffer.from(plainText, 'utf8').toString('base64');
        return `enc:b64:${b64}`;
    }

    /**
     * Decrypts field previously encrypted with encryptField.
     *
     * @param {string} cipherText
     * @returns {string}
     */
    decryptField(cipherText) {
        if (!cipherText || typeof cipherText !== 'string') return '';
        if (cipherText.startsWith('enc:safe:')) {
            try {
                const buf = Buffer.from(cipherText.slice(9), 'base64');
                return safeStorage.decryptString(buf);
            } catch {
                return '';
            }
        }
        if (cipherText.startsWith('enc:b64:')) {
            try {
                return Buffer.from(cipherText.slice(8), 'base64').toString('utf8');
            } catch {
                return '';
            }
        }
        return cipherText;
    }

    /**
     * Loads and decrypts launcher configuration from disk.
     *
     * @returns {object}
     */
    loadConfig() {
        if (!fs.existsSync(this.configFile)) {
            return { ...DEFAULT_CONFIG };
        }

        try {
            const raw = fs.readFileSync(this.configFile, 'utf8');
            const parsed = JSON.parse(raw);

            return {
                discordToken: this.decryptField(parsed.discordToken),
                clientId: parsed.clientId || '',
                clientSecret: this.decryptField(parsed.clientSecret),
                guildId: parsed.guildId || '',
                apiSecret: this.decryptField(parsed.apiSecret),
                port: Number(parsed.port) || 3001,
                isConfigured: Boolean(parsed.isConfigured),
                cookiesFile: parsed.cookiesFile || '',
                cookiesFromBrowser: parsed.cookiesFromBrowser || '',
                supabaseUrl: parsed.supabaseUrl || DEFAULT_CONFIG.supabaseUrl,
                supabaseKey: this.decryptField(parsed.supabaseKey) || DEFAULT_CONFIG.supabaseKey,
                minimizeToTray: parsed.minimizeToTray !== undefined ? Boolean(parsed.minimizeToTray) : false,
                playbackLeveling: parsed.playbackLeveling !== false,
                voiceEnabled: parsed.voiceEnabled !== undefined ? Boolean(parsed.voiceEnabled) : false,
                groqApiKey: this.decryptField(parsed.groqApiKey) || '',
            };
        } catch {
            return { ...DEFAULT_CONFIG };
        }
    }

    // Keep the Sound credential out of config:get and the generated .env file.
    storedSoundKey(config) {
        if (!fs.existsSync(this.configFile)) return '';
        let saved;
        try { saved = JSON.parse(fs.readFileSync(this.configFile, 'utf8')); } catch { return ''; }
        if (saved.clientId !== String(config.clientId) || saved.guildId !== String(config.guildId)) return '';
        const key = saved.soundApiSecret;
        return typeof key === 'string' && key.startsWith('enc:safe:') ? key : '';
    }

    soundEnvironment(config) {
        if (!config.voiceEnabled) return {};
        const key = this.decryptField(this.storedSoundKey(config));
        return key ? { IGNITE_SOUND_API_SECRET: key } : {};
    }

    /**
     * Saves configuration to disk with encrypted sensitive fields.
     *
     * @param {object} newConfig
     * @returns {{ success: boolean, errors?: string[] }}
     */
    saveConfig(newConfig) {
        const validation = validateConfig(newConfig);
        if (!validation.valid) {
            return { success: false, errors: validation.errors };
        }

        const imported = newConfig.soundApiSecret;
        const soundKey = imported === undefined
            ? this.storedSoundKey(newConfig) : this.encryptField(String(imported).trim());
        if (soundKey && !soundKey.startsWith('enc:safe:')) {
            return { success: false, errors: ['No se pudo cifrar la clave de Ignite Sound.'] };
        }

        const toStore = {
            ...(soundKey ? { soundApiSecret: soundKey } : {}),
            discordToken: this.encryptField(newConfig.discordToken.trim()),
            clientId: String(newConfig.clientId).trim(),
            clientSecret: this.encryptField(newConfig.clientSecret.trim()),
            guildId: String(newConfig.guildId).trim(),
            apiSecret: this.encryptField(newConfig.apiSecret.trim()),
            port: Number(newConfig.port),
            isConfigured: true,
            cookiesFile: (newConfig.cookiesFile || '').trim(),
            cookiesFromBrowser: (newConfig.cookiesFromBrowser || '').trim(),
            supabaseUrl: (newConfig.supabaseUrl || '').trim(),
            supabaseKey: this.encryptField((newConfig.supabaseKey || '').trim()),
            minimizeToTray: newConfig.minimizeToTray !== undefined ? Boolean(newConfig.minimizeToTray) : false,
            playbackLeveling: newConfig.playbackLeveling ?? this.loadConfig().playbackLeveling,
            voiceEnabled: newConfig.voiceEnabled !== undefined ? Boolean(newConfig.voiceEnabled) : false,
            groqApiKey: this.encryptField((newConfig.groqApiKey || '').trim()),
            updatedAt: new Date().toISOString(),
        };

        const tmpFile = `${this.configFile}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(toStore, null, 2), 'utf8');
        fs.renameSync(tmpFile, this.configFile);

        return { success: true };
    }

    /**
     * Generates standard .env string matching ignite-music requirements.
     *
     * @param {object} config Decrypted config
     * @returns {string}
     */
    formatEnvContent(config) {
        const lines = [
            '# Generated automatically by Ignite Music Desktop Launcher',
            `# Updated: ${new Date().toISOString()}`,
            '',
            `TOKEN=${config.discordToken.trim()}`,
            `DISCORD_TOKEN=${config.discordToken.trim()}`,
            `CLIENT_ID=${String(config.clientId).trim()}`,
            `CLIENT_SECRET=${config.clientSecret.trim()}`,
            `GUILD_ID=${String(config.guildId).trim()}`,
            `API_SECRET=${config.apiSecret.trim()}`,
            `PORT=${Number(config.port) || 3001}`,
            `API_PORT=${Number(config.port) || 3001}`,
            `PLAYBACK_LEVELING=${config.playbackLeveling !== false}`,
            'API_ENABLED=true',
            'API_ALLOWED_ORIGINS=*',
            'NODE_ENV=production',
            'AUTO_TUNNEL=true',
        ];

        if (config.cookiesFile) lines.push(`COOKIES_FILE=${config.cookiesFile.trim()}`);
        if (config.cookiesFromBrowser) lines.push(`COOKIES_FROM_BROWSER=${config.cookiesFromBrowser.trim()}`);
        if (config.supabaseUrl) lines.push(`SUPABASE_URL=${config.supabaseUrl.trim()}`);
        if (config.supabaseKey) {
            lines.push(`SUPABASE_KEY=${config.supabaseKey.trim()}`);
            lines.push(`SUPABASE_ANON_KEY=${config.supabaseKey.trim()}`);
            lines.push(`SUPABASE_SERVICE_ROLE_KEY=${config.supabaseKey.trim()}`);
        }
        if (config.voiceEnabled) {
            lines.push('VOICE_ENABLED=true');
            if (config.groqApiKey) lines.push(`GROQ_API_KEY=${config.groqApiKey.trim()}`);
        } else {
            lines.push('VOICE_ENABLED=false');
        }

        lines.push('');
        return lines.join('\n');
    }

    /**
     * Writes .env file to the target ignite-music directory atomically.
     *
     * @param {string} targetDir Path to ignite-music directory
     * @param {object} [providedConfig] Optional config override (decrypted)
     * @returns {boolean}
     */
    writeEnvFile(targetDir, providedConfig) {
        const config = providedConfig || this.loadConfig();
        if (!config.isConfigured) return false;

        const envContent = this.formatEnvContent(config);
        const envPath = path.join(targetDir, '.env');
        const tmpPath = `${envPath}.tmp`;

        fs.writeFileSync(tmpPath, envContent, 'utf8');
        fs.renameSync(tmpPath, envPath);
        return true;
    }

    /**
     * Stores or imports a cookies.txt file into the managed data directory.
     *
     * @param {string} sourcePathOrContent Absolute file path or raw string content
     * @param {boolean} [isContent=false] True if sourcePathOrContent is raw string
     * @returns {{ success: boolean, filePath?: string, error?: string }}
     */
    saveCookiesFile(sourcePathOrContent, isContent = false) {
        try {
            this.ensureDir();
            const destPath = path.join(this.dataDir, 'cookies.txt');

            if (isContent) {
                fs.writeFileSync(destPath, sourcePathOrContent, 'utf8');
            } else {
                if (!sourcePathOrContent || !fs.existsSync(sourcePathOrContent)) {
                    return { success: false, error: 'El archivo de cookies de origen no existe.' };
                }
                fs.copyFileSync(sourcePathOrContent, destPath);
            }

            // Also mirror to active service current directory if it exists
            const serviceCookies = path.join(this.dataDir, 'service', 'current', 'cookies.txt');
            if (fs.existsSync(path.dirname(serviceCookies))) {
                try {
                    fs.copyFileSync(destPath, serviceCookies);
                } catch { /* ignore */ }
            }

            let toStore = {};
            if (fs.existsSync(this.configFile)) {
                try {
                    toStore = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
                } catch { /* ignore */ }
            }
            toStore.cookiesFile = destPath;
            toStore.updatedAt = new Date().toISOString();
            const tmpFile = `${this.configFile}.tmp`;
            fs.writeFileSync(tmpFile, JSON.stringify(toStore, null, 2), 'utf8');
            fs.renameSync(tmpFile, this.configFile);

            return { success: true, filePath: destPath };
        } catch (err) {
            return { success: false, error: err.message };
        }
    }

    /**
     * Removes the managed cookies.txt file and clears config reference.
     *
     * @returns {{ success: boolean }}
     */
    removeCookiesFile() {
        try {
            const destPath = path.join(this.dataDir, 'cookies.txt');
            if (fs.existsSync(destPath)) {
                fs.unlinkSync(destPath);
            }

            const serviceCookies = path.join(this.dataDir, 'service', 'current', 'cookies.txt');
            if (fs.existsSync(serviceCookies)) {
                try { fs.unlinkSync(serviceCookies); } catch { /* ignore */ }
            }

            let toStore = {};
            if (fs.existsSync(this.configFile)) {
                try {
                    toStore = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
                } catch { /* ignore */ }
            }
            toStore.cookiesFile = '';
            toStore.updatedAt = new Date().toISOString();
            const tmpFile = `${this.configFile}.tmp`;
            fs.writeFileSync(tmpFile, JSON.stringify(toStore, null, 2), 'utf8');
            fs.renameSync(tmpFile, this.configFile);

            return { success: true };
        } catch {
            return { success: false };
        }
    }

    /**
     * Returns whether a valid cookies.txt is currently configured and present.
     *
     * @returns {{ configured: boolean, path?: string, size?: number }}
     */
    getCookiesStatus() {
        const destPath = path.join(this.dataDir, 'cookies.txt');
        if (fs.existsSync(destPath)) {
            const stats = fs.statSync(destPath);
            return { configured: true, path: destPath, size: stats.size };
        }
        const cfg = this.loadConfig();
        if (cfg.cookiesFile && fs.existsSync(cfg.cookiesFile)) {
            const stats = fs.statSync(cfg.cookiesFile);
            return { configured: true, path: cfg.cookiesFile, size: stats.size };
        }
        return { configured: false };
    }
}

module.exports = {
    ConfigManager,
    validateConfig,
    generateApiSecret,
    DEFAULT_CONFIG,
};
