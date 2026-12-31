#!/usr/bin/env node

const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const { ensurePluginDeps } = require('./install-deps');

const execAsync = promisify(exec);

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
};

function log(message, color = '') {
  if (process.argv.includes('--silent')) return;
  console.log(`${color}${message}${colors.reset}`);
}

// Recursive copy function that handles both files and directories
function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    const entries = fs.readdirSync(src);
    for (const entry of entries) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

function assertFilesExist(basePath, files, pluginName) {
  const missing = files.filter((file) => !fs.existsSync(path.join(basePath, file)));
  if (missing.length) {
    throw new Error(
      `${pluginName} build is missing required asset(s): ${missing.join(', ')}`,
    );
  }
}

// Plugin built with ../scripts/build-with-esbuild.js: build, then copy dist/ to assets.
function esbuildPlugin(name) {
  return {
    name,
    path: name,
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(__dirname, '../../../src/assets/bundled-plugins', name);
      copyRecursive(path.join(pluginPath, 'dist'), targetDir);
      assertFilesExist(
        targetDir,
        ['manifest.json', 'plugin.js', 'icon.svg', 'i18n/en.json'],
        name,
      );
      return 'Built and copied to assets';
    },
  };
}

// Plugin configurations
const plugins = [
  {
    name: 'procrastination-buster',
    path: 'procrastination-buster',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      assertFilesExist(
        path.join(pluginPath, 'dist'),
        ['i18n/en.json', 'i18n/de.json'],
        'procrastination-buster',
      );
      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/procrastination-buster',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      assertFilesExist(
        targetDir,
        ['i18n/en.json', 'i18n/de.json'],
        'procrastination-buster',
      );
      return 'Built and copied to assets';
    },
  },
  // Migrated built-in plugins
  {
    name: 'api-test-plugin',
    path: 'api-test-plugin',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/api-test-plugin',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const files = [
        'manifest.json',
        'plugin.js',
        'index.html',
        'config-schema.json',
        'icon.svg',
      ];
      for (const file of files) {
        const src = path.join(pluginPath, file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
      return 'Copied to assets';
    },
  },
  {
    name: 'sync-md',
    path: 'sync-md',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      try {
        // Try normal build first
        await execAsync(`cd ${pluginPath} && npm run build`);
      } catch (buildError) {
        // If normal build fails, try emergency build
        console.log('  Normal build failed, trying emergency build...');
        await execAsync(`cd ${pluginPath} && node scripts/emergency-build.js`);
      }

      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/sync-md',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'yesterday-tasks-plugin',
    path: 'yesterday-tasks-plugin',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/yesterday-tasks-plugin',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const files = ['manifest.json', 'plugin.js', 'index.html', 'icon.svg'];
      for (const file of files) {
        const src = path.join(pluginPath, file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
      const i18nSrc = path.join(pluginPath, 'i18n');
      if (fs.existsSync(i18nSrc)) {
        copyRecursive(i18nSrc, path.join(targetDir, 'i18n'));
      }
      return 'Copied to assets';
    },
  },
  {
    name: 'ai-productivity-prompts',
    path: 'ai-productivity-prompts',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/ai-productivity-prompts',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'automations',
    path: 'automations',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      // Copy to assets directory
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/automations',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'github-issue-provider',
    path: 'github-issue-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/github-issue-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'voice-reminder',
    path: 'voice-reminder',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/voice-reminder',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const files = ['manifest.json', 'plugin.js', 'icon.svg'];
      for (const file of files) {
        const src = path.join(pluginPath, file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
      // Copy i18n directory
      const i18nSrc = path.join(pluginPath, 'i18n');
      if (fs.existsSync(i18nSrc)) {
        copyRecursive(i18nSrc, path.join(targetDir, 'i18n'));
      }
      return 'Copied to assets';
    },
  },
  {
    name: 'parallel-code',
    path: 'parallel-code',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/parallel-code',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const files = ['manifest.json', 'plugin.js', 'icon.svg'];
      for (const file of files) {
        fs.copyFileSync(path.join(pluginPath, file), path.join(targetDir, file));
      }
      copyRecursive(path.join(pluginPath, 'i18n'), path.join(targetDir, 'i18n'));
      return 'Copied to assets';
    },
  },
  {
    name: 'clickup-issue-provider',
    path: 'clickup-issue-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/clickup-issue-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'open-project-issue-provider',
    path: 'open-project-issue-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/open-project-issue-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'caldav-issue-provider',
    path: 'caldav-issue-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/caldav-issue-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'google-calendar-provider',
    path: 'google-calendar-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/google-calendar-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'caldav-calendar-provider',
    path: 'caldav-calendar-provider',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/caldav-calendar-provider',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          const src = path.join(distPath, file);
          const dest = path.join(targetDir, file);
          copyRecursive(src, dest);
        }
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'doc-mode',
    path: 'doc-mode',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/doc-mode',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      // editor.js is inlined into index.html; only ship the runtime files.
      const distFiles = ['manifest.json', 'plugin.js', 'index.html', 'icon.svg'];
      for (const file of distFiles) {
        const src = path.join(pluginPath, 'dist', file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) copyRecursive(src, dest);
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'task-dependencies',
    path: 'task-dependencies',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/task-dependencies',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      // The iframe bundle is inlined into index.html; only ship the runtime files.
      const distFiles = ['manifest.json', 'plugin.js', 'index.html', 'icon.svg', 'i18n'];
      for (const file of distFiles) {
        const src = path.join(pluginPath, 'dist', file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) copyRecursive(src, dest);
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'ai-command',
    path: 'ai-command',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/ai-command',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      // app.js is inlined into index.html; only ship the runtime files.
      const distFiles = ['manifest.json', 'plugin.js', 'index.html', 'icon.svg'];
      for (const file of distFiles) {
        const src = path.join(pluginPath, 'dist', file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) copyRecursive(src, dest);
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'app-auto-track',
    path: 'app-auto-track',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/app-auto-track',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distFiles = [
        'manifest.json',
        'plugin.js',
        'config-schema.json',
        'icon.svg',
        'i18n',
      ];
      for (const file of distFiles) {
        const src = path.join(pluginPath, 'dist', file);
        const dest = path.join(targetDir, file);
        if (fs.existsSync(src)) copyRecursive(src, dest);
      }
      return 'Built and copied to assets';
    },
  },
  {
    name: 'todoist-import',
    path: 'todoist-import',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/todoist-import',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          copyRecursive(path.join(distPath, file), path.join(targetDir, file));
        }
      }
      assertFilesExist(
        targetDir,
        ['manifest.json', 'plugin.js', 'index.html', 'icon.svg', 'i18n/en.json'],
        'todoist-import',
      );
      return 'Built and copied to assets';
    },
  },
  {
    name: 'ticktick-import',
    path: 'ticktick-import',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/ticktick-import',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          copyRecursive(path.join(distPath, file), path.join(targetDir, file));
        }
      }
      assertFilesExist(
        targetDir,
        ['manifest.json', 'plugin.js', 'index.html', 'icon.svg', 'i18n/en.json'],
        'ticktick-import',
      );
      return 'Built and copied to assets';
    },
  },
  {
    name: 'ms-todo-import',
    path: 'ms-todo-import',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/ms-todo-import',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          copyRecursive(path.join(distPath, file), path.join(targetDir, file));
        }
      }
      assertFilesExist(
        targetDir,
        ['manifest.json', 'plugin.js', 'index.html', 'icon.svg', 'i18n/en.json'],
        'ms-todo-import',
      );
      return 'Built and copied to assets';
    },
  },
  {
    name: 'invoicing',
    path: 'invoicing',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      await execAsync(`cd ${pluginPath} && npm run build`);
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/invoicing',
      );
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const distPath = path.join(pluginPath, 'dist');
      if (fs.existsSync(distPath)) {
        const files = fs.readdirSync(distPath);
        for (const file of files) {
          copyRecursive(path.join(distPath, file), path.join(targetDir, file));
        }
      }
      assertFilesExist(
        targetDir,
        ['manifest.json', 'plugin.js', 'index.html', 'icon.svg', 'i18n/en.json'],
        'invoicing',
      );
      return 'Built and copied to assets';
    },
  },
  esbuildPlugin('gitea-issue-provider'),
  esbuildPlugin('onedev-issue-provider'),
  esbuildPlugin('linear-issue-provider'),
  esbuildPlugin('trello-issue-provider'),
  esbuildPlugin('azure-devops-issue-provider'),
  esbuildPlugin('redmine-issue-provider'),
  esbuildPlugin('nextcloud-deck-issue-provider'),
  esbuildPlugin('gitlab-issue-provider'),
  {
    name: 'brain-dump',
    path: 'brain-dump',
    copyToAssets: true,
    buildCommand: async (pluginPath) => {
      const targetDir = path.join(
        __dirname,
        '../../../src/assets/bundled-plugins/brain-dump',
      );
      fs.mkdirSync(targetDir, { recursive: true });
      for (const file of ['manifest.json', 'plugin.js', 'icon.svg']) {
        fs.copyFileSync(path.join(pluginPath, file), path.join(targetDir, file));
      }
      return 'Copied to assets';
    },
  },
];

async function buildPlugin(plugin) {
  const startTime = Date.now();
  log(`\n📦 Building ${plugin.name}...`, colors.cyan);

  try {
    // Check if plugin directory exists
    if (!fs.existsSync(plugin.path)) {
      throw new Error(`Plugin directory not found: ${plugin.path}`);
    }

    // Run build command
    log(`  Building...`, colors.yellow);
    const result = await plugin.buildCommand(plugin.path);

    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`✅ ${plugin.name} - ${result} (${duration}s)`, colors.green);

    return { plugin: plugin.name, success: true, duration };
  } catch (error) {
    const duration = ((Date.now() - startTime) / 1000).toFixed(1);
    log(`❌ ${plugin.name} - Build failed (${duration}s)`, colors.red);
    if (error.stdout) {
      log(`  stdout: ${error.stdout}`, colors.red);
    }
    if (error.stderr) {
      log(`  stderr: ${error.stderr}`, colors.red);
    }

    return { plugin: plugin.name, success: false, error: error.message, duration };
  }
}

async function buildAll() {
  log('\n🚀 Building all plugins...', colors.bright);
  const startTime = Date.now();

  // One install for the whole plugin-dev workspace; plugins build in parallel.
  ensurePluginDeps({ log, silent: process.argv.includes('--silent') });

  // Build plugins in parallel
  const results = await Promise.all(plugins.map(buildPlugin));

  // Summary
  const totalDuration = ((Date.now() - startTime) / 1000).toFixed(1);
  const successful = results.filter((r) => r.success).length;
  const failed = results.filter((r) => !r.success).length;

  log('\n📊 Build Summary:', colors.bright);
  log(`  Total plugins: ${plugins.length}`);
  log(`  Successful: ${successful}`, colors.green);
  if (failed > 0) {
    log(`  Failed: ${failed}`, colors.red);
  }
  log(`  Total time: ${totalDuration}s`);

  // List outputs
  log('\n📁 Build outputs:', colors.bright);

  // Check for other plugin outputs
  for (const plugin of plugins) {
    const distPath = path.join(plugin.path, 'dist');
    if (fs.existsSync(distPath)) {
      const pluginZip = path.join(distPath, 'plugin.zip');
      if (fs.existsSync(pluginZip)) {
        const stats = fs.statSync(pluginZip);
        const size = (stats.size / 1024).toFixed(1);
        log(`  • ${plugin.path}/dist/plugin.zip (${size} KB)`);
      } else {
        log(`  • ${plugin.path}/dist/`);
      }
    }
  }

  if (failed > 0) {
    process.exit(1);
  }
}

// Run if called directly
if (require.main === module) {
  buildAll().catch((error) => {
    // console.error, not log(): a failure must show even with --silent
    console.error(`${colors.red}\n❌ Build failed: ${error.message}${colors.reset}`);
    process.exit(1);
  });
}

module.exports = { buildAll, plugins };
