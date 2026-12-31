const { InlineKeyboard } = require('grammy');
const config = require('../config');
const { getAccessProfile } = require('../utils/capabilities');
const { cancelActiveFlow, resetSession } = require('../utils/sessionState');
const { escapeHtml, renderMenu } = require('../utils/ui');
const { buildCallbackData } = require('../utils/actions');
const { getMenuRowsForAccess } = require('./manifest');

function getMiniAppLaunchUrl() {
    const configured = String(config.miniApp?.url || '').trim();
    if (configured) return configured;
    try {
        return new URL('/miniapp', config.apiUrl).toString();
    } catch {
        return '';
    }
}

function appendMiniAppLaunchButton(keyboard, label = '🧭 Admin Console') {
    const launchUrl = getMiniAppLaunchUrl();
    if (!launchUrl) return false;
    if (typeof keyboard.webApp === 'function') {
        keyboard.row().webApp(label, launchUrl);
    } else {
        keyboard.row().url(label, launchUrl);
    }
    return true;
}

async function handleMenu(ctx) {
    try {
        await cancelActiveFlow(ctx, 'command:/menu');
        resetSession(ctx);

        const access = await getAccessProfile(ctx);
        const isAuthorized = Boolean(access.isAuthorized);
        const isOwner = access.isAdmin;

        const kb = new InlineKeyboard();
        const menuRows = getMenuRowsForAccess(access);
        menuRows.forEach((row, index) => {
            for (const action of row) {
                kb.text(action.text, buildCallbackData(ctx, action.callback));
            }
            if (index < menuRows.length - 1) kb.row();
        });

        if (isOwner) {
            appendMiniAppLaunchButton(kb);
        } else if (!isAuthorized) {
            const adminUsername = (config.admin.username || '').replace(/^@/, '');
            if (adminUsername) {
                kb.row().url('📱 Request Access', `https://t.me/${adminUsername}`);
            }
        }

        const commonHint = 'SMS and Email actions are grouped under /sms and /email.';
        const accessHint = isAuthorized
            ? 'Authorized access enabled.'
            : 'Limited access: request approval to run actions.';
        const menuText = isOwner
            ? `<b>${escapeHtml('Administrator Menu')}</b>\n${escapeHtml('Choose an action')}\n• ${escapeHtml('Admin tools enabled')}\n• ${escapeHtml(commonHint)}`
            : `<b>${escapeHtml('Quick Actions Menu')}</b>\n${escapeHtml('Tap a shortcut')}\n• ${escapeHtml(commonHint)}\n• ${escapeHtml(accessHint)}`;

        await renderMenu(ctx, menuText, kb, { parseMode: 'HTML' });
    } catch (error) {
        console.error('Menu command error:', error);
        await ctx.reply('❌ Unable to open the menu right now. Please run /menu again.');
    }
}

function registerMenuCommand(bot) {
    bot.command('menu', handleMenu);
}

module.exports = {
    registerMenuCommand,
    handleMenu
};
