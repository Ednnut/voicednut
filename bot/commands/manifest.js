'use strict';

const COMMAND_MODULES = Object.freeze([
  { module: 'call', exportName: 'registerCallCommand', key: 'call' },
  { module: 'sms', exportName: 'registerSmsCommands', key: 'sms' },
  { module: 'email', exportName: 'registerEmailCommands', key: 'email' },
  { module: 'scripts', exportName: 'registerScriptsCommand', key: 'scripts' },
  { module: 'users', exportName: 'registerUserListCommand', key: 'users' },
  { module: 'persona', exportName: 'registerPersonaCommand', key: 'persona' },
  { module: 'calllog', exportName: 'registerCalllogCommand', key: 'calllog' },
  { module: 'callerFlags', exportName: 'registerCallerFlagsCommand', key: 'callerFlags' },
  { module: 'help', exportName: 'registerHelpCommand', key: 'help' },
  { module: 'menu', exportName: 'registerMenuCommand', key: 'menu' },
  { module: 'guide', exportName: 'registerGuideCommand', key: 'guide' },
  { module: 'api', exportName: 'registerApiCommands', key: 'api' },
  { module: 'provider', exportName: 'registerProviderCommand', key: 'provider' },
]);

const DIRECT_COMMANDS = Object.freeze({ start: 'start', admin: 'admin' });

const COMMAND_LISTS = Object.freeze({
  admin: Object.freeze([
    { command: 'start', description: 'Start or restart the bot' },
    { command: 'help', description: 'Show available commands' },
    { command: 'menu', description: 'Show quick action menu' },
    { command: 'guide', description: 'Show detailed usage guide' },
    { command: 'health', description: 'Check bot and API health' },
    { command: 'call', description: 'Start outbound voice call' },
    { command: 'calllog', description: 'Call history and search' },
    { command: 'sms', description: 'Open SMS center' },
    { command: 'email', description: 'Open Email center' },
    { command: 'smssender', description: 'Bulk SMS center (admin only)' },
    { command: 'mailer', description: 'Bulk email center (admin only)' },
    { command: 'scripts', description: 'Manage call & SMS scripts (admin only)' },
    { command: 'persona', description: 'Manage personas (admin only)' },
    { command: 'provider', description: 'Manage call provider (admin only)' },
    { command: 'callerflags', description: 'Manage caller flags (admin only)' },
    { command: 'users', description: 'Manage users (admin only)' },
    { command: 'admin', description: 'Open Mini App admin console' },
    { command: 'status', description: 'System status (admin only)' },
  ]),
  user: Object.freeze([
    { command: 'start', description: 'Start or restart the bot' },
    { command: 'help', description: 'Show available commands' },
    { command: 'menu', description: 'Show quick action menu' },
    { command: 'guide', description: 'Show detailed usage guide' },
    { command: 'health', description: 'Check bot and API health' },
    { command: 'call', description: 'Start outbound voice call' },
    { command: 'calllog', description: 'Call history and search' },
    { command: 'sms', description: 'Open SMS center' },
    { command: 'email', description: 'Open Email center' },
  ]),
  guest: Object.freeze([
    { command: 'start', description: 'Start or restart the bot' },
    { command: 'help', description: 'Learn how the bot works' },
    { command: 'menu', description: 'Browse the feature menu' },
    { command: 'guide', description: 'View the user guide' },
  ]),
});

const HELP_COMMANDS = Object.freeze({
  call: Object.freeze([
    '📞 /call — launch a fresh voice session (requires access)',
    '📜 /calllog — browse recent calls, search, and events',
  ]),
  sms: Object.freeze([
    '💬 /sms — open the SMS center (send, schedule, status, threads, stats)',
  ]),
  email: Object.freeze([
    '📧 /email — open the Email center (send, status, templates)',
  ]),
  info: Object.freeze([
    '🩺 /health or /ping — check bot & API health',
    '📚 /guide — view the master user guide (access required)',
    '📋 /menu — reopen quick actions (access required)',
    '❓ /help — show this message again',
  ]),
  admin: Object.freeze([
    '👥 /users — manage authorized personnel',
    '📵 /callerflags — manage inbound caller flags',
    '📣 /smssender — bulk SMS center',
    '📦 /mailer — bulk email center',
    '🧪 /status — deep system status',
    '🧭 /admin — open the Mini App admin console',
    '🧰 /scripts — manage reusable prompts',
    '🍃 /persona — sculpt adaptive agents',
    '🔀 /provider — view or switch voice providers',
  ]),
});

const MENU_ACTIONS = Object.freeze({
  call: { callback: 'CALL', title: 'Call', lockedTitle: 'Call' },
  sms: { callback: 'SMS', title: 'SMS', lockedTitle: 'SMS' },
  email: { callback: 'EMAIL', title: 'Email', lockedTitle: 'Email' },
  calllog: { callback: 'CALLLOG', title: 'Call Log', lockedTitle: 'Call Log' },
  guide: { callback: 'GUIDE', title: 'Guide' },
  help: { callback: 'HELP', title: 'Help' },
  health: { callback: 'HEALTH', title: 'Health' },
  status: { callback: 'STATUS', title: 'Status' },
  users: { callback: 'USERS', title: 'Users' },
  scripts: { callback: 'SCRIPTS', title: 'Scripts' },
  callerFlags: { callback: 'CALLER_FLAGS', title: 'Caller Flags' },
  provider: { callback: 'PROVIDER_STATUS', title: 'Provider' },
  bulkSms: { callback: 'BULK_SMS', title: 'SMS Sender' },
  bulkEmail: { callback: 'BULK_EMAIL', title: 'Mailer' },
});

function menuAction(action, enabled = true) {
  return {
    text: `${enabled ? action.emoji || '' : '🔒 '}${enabled ? action.title : action.lockedTitle || action.title}`,
    callback: action.callback,
  };
}

function getMenuRowsForAccess(access) {
  const isAuthorized = Boolean(access?.isAuthorized);
  const isAdmin = Boolean(access?.isAdmin);
  const rows = [
    [menuAction({ ...MENU_ACTIONS.call, emoji: '📞 ' }, isAuthorized), menuAction({ ...MENU_ACTIONS.sms, emoji: '💬 ' }, isAuthorized)],
    [menuAction({ ...MENU_ACTIONS.email, emoji: '📧 ' }, isAuthorized), menuAction({ ...MENU_ACTIONS.calllog, emoji: '📜 ' }, isAuthorized)],
    [menuAction({ ...MENU_ACTIONS.guide, emoji: '📚 ' }), menuAction({ ...MENU_ACTIONS.help, emoji: 'ℹ️ ' })],
  ];
  if (isAuthorized) rows.push(isAdmin
    ? [menuAction({ ...MENU_ACTIONS.health, emoji: '🏥 ' }), menuAction({ ...MENU_ACTIONS.status, emoji: '🔍 ' })]
    : [menuAction({ ...MENU_ACTIONS.health, emoji: '🏥 ' })]);
  if (isAdmin) {
    rows.push(
      [menuAction({ ...MENU_ACTIONS.users, emoji: '👥 ' }), menuAction({ ...MENU_ACTIONS.scripts, emoji: '🧰 ' })],
      [menuAction({ ...MENU_ACTIONS.callerFlags, emoji: '📵 ' }), menuAction({ ...MENU_ACTIONS.provider, emoji: '☎️ ' })],
      [menuAction({ ...MENU_ACTIONS.bulkSms, emoji: '📤 ' }), menuAction({ ...MENU_ACTIONS.bulkEmail, emoji: '📧 ' })],
    );
  }
  return rows;
}

function getCommandsForAccess(access) {
  const role = access?.isAuthorized ? (access.isAdmin ? 'admin' : 'user') : 'guest';
  return COMMAND_LISTS[role].map((command) => ({ ...command }));
}

function getHelpCommandGroups(isAdmin) {
  return {
    call: [...HELP_COMMANDS.call],
    sms: [...HELP_COMMANDS.sms],
    email: [...HELP_COMMANDS.email],
    info: [...HELP_COMMANDS.info],
    admin: isAdmin ? [...HELP_COMMANDS.admin] : [],
  };
}

function registerCommandModules(bot) {
  for (const entry of COMMAND_MODULES) {
    const commandModule = require(`./${entry.module}`);
    const register = commandModule[entry.exportName];
    if (typeof register !== 'function') {
      throw new TypeError(`Missing command registrar: ${entry.key}`);
    }
    register(bot);
  }
}

module.exports = {
  COMMAND_MODULES,
  COMMAND_LISTS,
  DIRECT_COMMANDS,
  getCommandsForAccess,
  getHelpCommandGroups,
  getMenuRowsForAccess,
  registerCommandModules,
};
