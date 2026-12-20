'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const targetDir = path.join(__dirname, '../resources/service/bundled');
const sourceDir = path.resolve(process.env.IGNITE_MUSIC_SOURCE_DIR || path.join(__dirname, '../../ignite-music'));
const sourceSpec = require('../service-source.json');

function ensureFingerprint(dir) {
    try {
        const marker = path.join(dir, 'node_modules', '.musicbot-installed');
        if (fs.existsSync(path.join(dir, 'node_modules')) && (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8').trim() === '')) {
            const hash = crypto.createHash('sha256');
            for (const file of ['package.json', 'package-lock.json']) {
                const full = path.join(dir, file);
                if (fs.existsSync(full)) hash.update(fs.readFileSync(full));
            }
            fs.writeFileSync(marker, hash.digest('hex'), 'utf8');
            console.log('[bundle-service] Ensured .musicbot-installed marker.');
        }
    } catch { /* ignore */ }
}

function copyRecursive(src, dest, filterFn) {
    if (!fs.existsSync(src)) return;
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const item of fs.readdirSync(src)) {
            const srcItem = path.join(src, item);
            const destItem = path.join(dest, item);
            if (filterFn ? filterFn(srcItem, item) : true) {
                copyRecursive(srcItem, destItem, filterFn);
            }
        }
    } else {
        fs.copyFileSync(src, dest);
    }
}

function pruneUnnecessaryFiles(dir) {
    const nodeModulesDir = path.join(dir, 'node_modules');
    if (!fs.existsSync(nodeModulesDir)) return;

    console.log('[bundle-service] Pruning devDependencies and build artifacts from bundled snapshot...');

    // Heavy devDependencies that are not used at runtime
    const devPkgs = ['@typescript', 'typescript', 'eslint', '@types'];
    for (const pkg of devPkgs) {
        const fullPkgPath = path.join(nodeModulesDir, pkg);
        if (fs.existsSync(fullPkgPath)) {
            try {
                fs.rmSync(fullPkgPath, { recursive: true, force: true });
                console.log(`[bundle-service] Removed unused dev dependency: ${pkg}`);
            } catch (err) {
                console.warn(`[bundle-service] Warning removing ${pkg}:`, err.message);
            }
        }
    }

    // Clean source maps, type definitions, doc files and test directories
    function cleanTree(current) {
        if (!fs.existsSync(current)) return;
        const entries = fs.readdirSync(current, { withFileTypes: true });
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                if (['.bin', 'test', 'tests', '__tests__', 'example', 'examples', 'docs'].includes(entry.name)) {
                    try { fs.rmSync(full, { recursive: true, force: true }); } catch { /* ignore */ }
                } else {
                    cleanTree(full);
                }
            } else if (entry.isFile()) {
                if (entry.name.endsWith('.map') ||
                    entry.name.endsWith('.d.ts') ||
                    entry.name.endsWith('.md') ||
                    entry.name === 'CHANGELOG' ||
                    entry.name === 'LICENSE') {
                    try { fs.unlinkSync(full); } catch { /* ignore */ }
                }
            }
        }
    }

    try {
        cleanTree(nodeModulesDir);
        console.log('[bundle-service] Pruning finished successfully.');
    } catch (err) {
        console.warn('[bundle-service] Warning during pruning:', err.message);
    }
}

function bundleService() {
    console.log('[bundle-service] Checking bundled bot service snapshot...');
    if (!fs.existsSync(path.join(sourceDir, 'index.js'))) throw new Error(`No se encontró el bot Node en ${sourceDir}`);
    const actualCommit = execFileSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    if (actualCommit !== sourceSpec.commit) throw new Error(`El bot está en ${actualCommit}; se requiere ${sourceSpec.commit}`);
    const committedAtMs = Number(execFileSync('git', ['-C', sourceDir, 'show', '-s', '--format=%ct', actualCommit], { encoding: 'utf8' }).trim()) * 1000;
    if (!Number.isSafeInteger(committedAtMs) || committedAtMs <= 0) throw new Error('Fecha de revisión del bot inválida.');
    const packageJson = JSON.parse(fs.readFileSync(path.join(sourceDir, 'package.json'), 'utf8'));
    if (!fs.existsSync(path.join(sourceDir, 'node_modules', 'discord.js'))) {
        throw new Error('Faltan las dependencias de producción del bot Node. Ejecuta npm ci --omit=dev en la fuente fijada.');
    }
    const expectedParent = path.resolve(__dirname, '../resources/service');
    if (path.dirname(path.resolve(targetDir)) !== expectedParent) throw new Error('Destino de empaquetado fuera de resources/service.');
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });

    {
        console.log(`[bundle-service] Copying bot from ${sourceDir} to ${targetDir}...`);
        
        // Only the runtime belongs in the installer. Local captures and credentials stay out.
        for (const entry of ['index.js', 'shard.js', 'src', 'languages', 'node_modules', 'package.json', 'package-lock.json']) {
            const srcPath = path.join(sourceDir, entry);
            if (!fs.existsSync(srcPath)) throw new Error('Missing service file: ' + entry);
            const destPath = path.join(targetDir, entry);

            copyRecursive(srcPath, destPath, (_full, name) => {
                return name !== '.git' && !name.startsWith('.env') && name !== 'cookies.txt';
            });
        }
        pruneUnnecessaryFiles(targetDir);
        fs.writeFileSync(path.join(targetDir, '.service-manifest.json'), JSON.stringify({
            repository: sourceSpec.repository,
            version: packageJson.version,
            commit: actualCommit,
            committedAtMs,
        }, null, 2), 'utf8');
        fs.writeFileSync(path.join(targetDir, '.snapshot-version'), actualCommit, 'utf8');
        ensureFingerprint(targetDir);
        console.log(`[bundle-service] Service bundled successfully (${packageJson.version}, ${actualCommit}).`);
    }
}

bundleService();
