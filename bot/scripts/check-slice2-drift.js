'use strict';

const fs = require('fs');
const path = require('path');

function walkJavaScript(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'tests') continue;
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walkJavaScript(fullPath));
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(fullPath);
  }
  return files;
}

function checkSlice2Drift(botRoot) {
  const manifest = require(path.join(botRoot, 'commands', 'manifest'));
  const inventory = JSON.parse(fs.readFileSync(
    path.join(botRoot, '..', 'miniapp', 'src', 'contracts', 'telegramCommandInventory.json'),
    'utf8',
  ));
  const issues = [];

  const inventoryPrimary = Object.values(inventory.primary)
    .map((command) => command.replace(/^\//, ''))
    .sort();
  const manifestPrimary = manifest.COMMAND_LISTS.admin
    .map(({ command }) => command)
    .sort();
  if (JSON.stringify(inventoryPrimary) !== JSON.stringify(manifestPrimary)) {
    issues.push('Telegram primary command inventory differs from the manifest');
  }

  for (const file of walkJavaScript(botRoot)) {
    const relative = path.relative(botRoot, file).replace(/\\/g, '/');
    if (relative === 'utils/httpClient.js') continue;
    const source = fs.readFileSync(file, 'utf8');
    if (/require\(['"](?:axios|node-fetch)['"]\)/.test(source)) {
      issues.push(`Direct HTTP client import outside httpClient.js: ${relative}`);
    }
    if (/(?:axios\.(?:get|post|put|patch|delete)|(?:http|https)\.request)\s*\(/.test(source)) {
      issues.push(`Direct HTTP transport outside httpClient.js: ${relative}`);
    }
  }

  const configSource = fs.readFileSync(path.join(botRoot, 'config.js'), 'utf8');
  if (!configSource.includes('SCRIPTS_API_URL') ||
      !configSource.includes('TEMPLATES_API_URL') ||
      !configSource.includes('canonical API_URL')) {
    issues.push('Deprecated Bot API URL handling drifted from canonical API_URL');
  }

  const handshake = require(path.join(botRoot, 'utils', 'apiStartupHandshake'));
  if (handshake.MINIMUM_CONTRACT_MAJOR !== 1 ||
      !handshake.REQUIRED_CAPABILITIES.includes('outbound_call') ||
      !handshake.REQUIRED_CAPABILITIES.includes('call_timeline')) {
    issues.push('Startup handshake required contract capabilities drifted');
  }

  if (issues.length) {
    const error = new Error(`Slice 2 drift detected:\n- ${issues.join('\n- ')}`);
    error.code = 'slice2_drift_detected';
    throw error;
  }
  return {
    primaryCommands: manifestPrimary,
    singleHttpClient: true,
    canonicalApiUrl: true,
  };
}

if (require.main === module) {
  try {
    const result = checkSlice2Drift(path.resolve(__dirname, '..'));
    process.stdout.write(`Slice 2 drift check passed (${result.primaryCommands.length} primary commands)\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { checkSlice2Drift };
