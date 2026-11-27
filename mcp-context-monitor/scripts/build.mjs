import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const TARGET_PLUGIN_DIR = process.env.AGY_PLUGIN_TARGET
  || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'context-monitor');

async function build() {
  await fs.mkdir(DIST_DIR, { recursive: true });

  // 1. Bundle MCP stdio server & /fork CLI into self-contained ESM files
  const nodeBanner = "#!/usr/bin/env node\nimport { createRequire as __agyCreateRequire } from 'node:module'; const require = __agyCreateRequire(import.meta.url);";
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(ROOT, 'src/server.mjs')],
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      outfile: path.join(DIST_DIR, 'server.mjs'),
      banner: { js: nodeBanner },
    }),
    esbuild.build({
      entryPoints: [path.join(ROOT, 'src/fork-cli.mjs')],
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      outfile: path.join(DIST_DIR, 'fork-cli.mjs'),
      banner: { js: nodeBanner },
    }),
  ]);

  // 2. Bundle UI client with @modelcontextprotocol/ext-apps into single HTML
  const uiBundle = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/ui.mjs')],
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    minify: true,
    write: false,
  });

  const uiJs = uiBundle.outputFiles[0].text;
  const template = await fs.readFile(path.join(ROOT, 'src/ui-template.html'), 'utf8');
  // Escape </script> inside bundled JS so HTML parser never terminates early
  const safeJs = uiJs.replace(/<\/script>/gi, '<\\/script>');
  const finalHtml = template.replace('/*__INLINE_SCRIPT__*/', () => safeJs);
  await fs.writeFile(path.join(DIST_DIR, 'app.html'), finalHtml, 'utf8');

  // 3. Assemble plugin directory under ~/.gemini/config/plugins/context-monitor
  await fs.mkdir(path.join(TARGET_PLUGIN_DIR, 'bin'), { recursive: true });
  await fs.mkdir(path.join(TARGET_PLUGIN_DIR, 'ui'), { recursive: true });
  await fs.mkdir(path.join(TARGET_PLUGIN_DIR, 'assets'), { recursive: true });
  await fs.mkdir(path.join(TARGET_PLUGIN_DIR, 'skills', 'fork'), { recursive: true });

  await Promise.all([
    fs.copyFile(path.join(ROOT, 'plugin/plugin.json'), path.join(TARGET_PLUGIN_DIR, 'plugin.json')),
    fs.copyFile(path.join(ROOT, 'plugin/mcp_config.json'), path.join(TARGET_PLUGIN_DIR, 'mcp_config.json')),
    fs.copyFile(path.join(ROOT, 'plugin/bin/run-server.sh'), path.join(TARGET_PLUGIN_DIR, 'bin/run-server.sh')),
    fs.copyFile(path.join(DIST_DIR, 'server.mjs'), path.join(TARGET_PLUGIN_DIR, 'bin/server.mjs')),
    fs.copyFile(path.join(DIST_DIR, 'fork-cli.mjs'), path.join(TARGET_PLUGIN_DIR, 'bin/fork-cli.mjs')),
    fs.copyFile(path.join(DIST_DIR, 'app.html'), path.join(TARGET_PLUGIN_DIR, 'ui/app.html')),
    fs.copyFile(path.join(ROOT, 'plugin/assets/logo.svg'), path.join(TARGET_PLUGIN_DIR, 'assets/logo.svg')),
    fs.copyFile(path.join(ROOT, 'plugin/skills/fork/SKILL.md'), path.join(TARGET_PLUGIN_DIR, 'skills/fork/SKILL.md')),
    fs.copyFile(path.join(ROOT, 'README.md'), path.join(TARGET_PLUGIN_DIR, 'README.md')),
  ]);

  await fs.chmod(path.join(TARGET_PLUGIN_DIR, 'bin/run-server.sh'), 0o755);
  await fs.chmod(path.join(TARGET_PLUGIN_DIR, 'bin/server.mjs'), 0o755);
  await fs.chmod(path.join(TARGET_PLUGIN_DIR, 'bin/fork-cli.mjs'), 0o755);

  const htmlStat = await fs.stat(path.join(TARGET_PLUGIN_DIR, 'ui/app.html'));
  const srvStat = await fs.stat(path.join(TARGET_PLUGIN_DIR, 'bin/server.mjs'));
  const cliStat = await fs.stat(path.join(TARGET_PLUGIN_DIR, 'bin/fork-cli.mjs'));
  console.log(`Built & installed plugin -> ${TARGET_PLUGIN_DIR}`);
  console.log(`  server.mjs:   ${(srvStat.size / 1024).toFixed(1)} KB`);
  console.log(`  fork-cli.mjs: ${(cliStat.size / 1024).toFixed(1)} KB`);
  console.log(`  app.html:     ${(htmlStat.size / 1024).toFixed(1)} KB`);
}

await build();
