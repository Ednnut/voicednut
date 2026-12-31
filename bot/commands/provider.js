const config = require('../config');
const httpClient = require('../utils/httpClient');
const { getProviderPreflight } = require('../utils/providerPreflightApi');
const { getSpekoSupportReference } = require('../utils/spekoSupportReferenceApi');
const { InlineKeyboard } = require('grammy');
const { buildLine, section, escapeMarkdown, renderMenu } = require('../utils/ui');
const { buildCallbackData } = require('../utils/actions');
const { getAccessProfile } = require('../utils/capabilities');
const { getAdminTokenForTelegramUser } = require('../utils/releaseApprovalApi');
const { getOperatorProviderStatus } = require('../utils/operatorProviderApi');
const { getSpekoToolReadiness, getSpekoInboundReadiness } = require('../utils/spekoToolReadinessApi');
const { startOperation, ensureOperationActive } = require('../utils/sessionState');
const { normalizeSupportReference, formatSpekoSupportReference } = require('../utils/spekoSupportReference');
const {
    buildCallReadinessMap,
    getProviderReadiness,
    formatSpekoReadiness,
    formatSpekoInboundReadiness,
    formatSpekoToolReadiness,
    formatSpekoInboundAssignment,
} = require('../utils/providerReadiness');

const ADMIN_HEADER_NAME = 'x-admin-token';
const SUPPORTED_PROVIDERS = ['twilio', 'plivo', 'vonage', 'speko'];
const STATUS_CACHE_TTL_MS = 8000;
const statusCache = {
    value: null,
    fetchedAt: 0
};

function normalizeProviders(status = {}) {
    const supportedValues = Array.isArray(status.supported_providers) && status.supported_providers.length > 0
        ? status.supported_providers
        : SUPPORTED_PROVIDERS;
    const supported = Array.from(new Set(supportedValues.map((item) => String(item).toLowerCase()))).filter(Boolean);
    const active = typeof status.provider === 'string' ? status.provider.toLowerCase() : '';
    return { supported, active };
}

function readinessBadge(value) {
    if (value === true) return '✅';
    if (value === false) return '⚠️';
    return '—';
}

function formatReadinessMatrix(status = {}) {
    const callState = status.providers?.call || {};
    const smsState = status.providers?.sms || {};
    const emailState = status.providers?.email || {};
    const providers = Array.from(new Set([
        ...(callState.supported_providers || SUPPORTED_PROVIDERS),
        ...(smsState.supported_providers || []),
        ...(emailState.supported_providers || [])
    ])).map((item) => String(item || '').toLowerCase()).filter(Boolean);
    if (!providers.length) {
        return section('🧪 Readiness Matrix', ['No provider readiness data available.']);
    }
    const lines = providers.map((provider) => {
        const callReady = readinessBadge(getProviderReadiness(status, 'call', provider));
        const smsReady = readinessBadge(getProviderReadiness(status, 'sms', provider));
        const emailReady = readinessBadge(getProviderReadiness(status, 'email', provider));
        return `• ${provider.toUpperCase()} → call ${callReady} | sms ${smsReady} | email ${emailReady}`;
    });
    return section('🧪 Readiness Matrix', lines);
}

function formatProviderStatus(status) {
    if (!status) {
        return section('⚙️ Call Provider Settings', ['No status data available.']);
    }

    const current = typeof status.provider === 'string' ? status.provider : 'unknown';
    const stored = typeof status.stored_provider === 'string' && status.stored_provider.length > 0
        ? status.stored_provider
        : current;
    const supportedValues = Array.isArray(status.supported_providers) && status.supported_providers.length > 0
        ? status.supported_providers
        : SUPPORTED_PROVIDERS;
    const smsProvider = String(status.sms_provider || status.providers?.sms?.provider || 'unknown').toUpperCase();
    const emailProvider = String(status.email_provider || status.providers?.email?.provider || 'unknown').toUpperCase();

    const details = [
        buildLine('•', `Current Provider`, `*${current.toUpperCase()}*`),
        buildLine('•', `Stored Default`, stored.toUpperCase()),
        buildLine('•', `SMS Provider`, smsProvider),
        buildLine('•', `Email Provider`, emailProvider),
        buildLine('•', `Supported Backbones`, supportedValues.join(', ').toUpperCase())
    ];
    const spekoEvidence = formatSpekoReadiness(status);
    if (spekoEvidence) details.push(buildLine('•', 'Speko evidence', spekoEvidence));
    const spekoInboundEvidence = formatSpekoInboundReadiness(status.speko_inbound_readiness);
    if (spekoInboundEvidence) details.push(buildLine('•', 'Speko inbound route', spekoInboundEvidence));
    return [
        section('⚙️ Call Provider Settings', details),
        formatReadinessMatrix(status)
    ].join('\n\n');
}

function buildProviderKeyboard(ctx, activeProvider = '', supportedProviders = []) {
    const keyboard = new InlineKeyboard();
    const providers = supportedProviders.length ? supportedProviders : SUPPORTED_PROVIDERS;
    providers.forEach((provider, index) => {
        const normalized = provider.toLowerCase();
        const isActive = normalized === activeProvider;
        const label = isActive ? `✅ ${normalized.toUpperCase()}` : normalized.toUpperCase();
        keyboard.text(label, buildCallbackData(ctx, `PROVIDER_CONFIRM:${normalized}`));

        const shouldInsertRow = index % 2 === 1 && index < providers.length - 1;
        if (shouldInsertRow) {
            keyboard.row();
        }
    });
    keyboard.row().text('🔄 Refresh', buildCallbackData(ctx, 'PROVIDER_STATUS'));
    keyboard.row().text('🧪 Staging tool evidence', buildCallbackData(ctx, 'SPEKO_TOOL_READINESS'));
    keyboard.row().text('📞 Staging inbound assignment', buildCallbackData(ctx, 'SPEKO_INBOUND_EVIDENCE'));
    keyboard.row().text('🔎 Lookup support reference', buildCallbackData(ctx, 'SPEKO_SUPPORT_LOOKUP'));
    keyboard.row().text('⬅️ Main Menu', buildCallbackData(ctx, 'MENU'));
    return keyboard;
}

async function spekoSupportReferenceFlow(conversation, ctx) {
    const opId = startOperation(ctx, 'speko-support-reference');
    const ensureActive = () => ensureOperationActive(ctx, opId);
    try {
        const access = await getAccessProfile(ctx);
        ensureActive();
        if (!access?.isAuthorized || !access?.isAdmin) {
            await ctx.reply('❌ Access denied. Support reference lookup is available to administrators only.');
            return;
        }

        await ctx.reply('Enter the Speko support reference (request ID), or type cancel.');
        const update = await conversation.wait();
        ensureActive();
        const input = update?.message?.text?.trim();
        if (['cancel', 'exit', 'quit'].includes(String(input || '').toLowerCase())) {
            await ctx.reply('Lookup cancelled.');
            return;
        }
        const reference = normalizeSupportReference(input);
        if (!reference) {
            await ctx.reply('❌ Invalid reference. Use 1–80 letters, numbers, dots, underscores, colons, or hyphens.');
            return;
        }

        const response = await getSpekoSupportReference(httpClient, config.apiUrl, reference, {
            [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
                config.admin.namedApiTokensByTelegramUserId,
                ctx.from?.id,
                config.admin.apiToken,
            ),
            'Content-Type': 'application/json',
        });
        ensureActive();
        await ctx.reply(formatSpekoSupportReference(response, reference));
    } catch (error) {
        if (error?.name === 'OperationCancelledError' || error?.name === 'AbortError') return;
        if (error.response?.status === 401 || error.response?.status === 403) {
            await ctx.reply('❌ Access denied.');
        } else if (error.response?.status === 400) {
            await ctx.reply('❌ Invalid support reference.');
        } else {
            await ctx.reply('⚠️ Support lookup is temporarily unavailable. Please try again later.');
        }
    }
}

async function showSpekoToolReadiness(ctx) {
    try {
        const access = await getAccessProfile(ctx);
        if (!access?.isAuthorized || !access?.isAdmin) {
            await ctx.reply('❌ Access denied. Staging evidence is available to administrators only.');
            return;
        }
        const data = await getSpekoToolReadiness(
            httpClient,
            config.apiUrl,
            { [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
                config.admin.namedApiTokensByTelegramUserId,
                ctx.from?.id,
                config.admin.apiToken,
            ) },
        );
        await ctx.reply(formatSpekoToolReadiness(data || {}));
    } catch (error) {
        if (error.response?.data?.evidence) {
            await ctx.reply(formatSpekoToolReadiness(error.response.data));
        } else {
            await ctx.reply('⚠️ Staging tool evidence is unavailable. No provider or agent changes were made.');
        }
    }
}

async function showSpekoInboundAssignment(ctx) {
    try {
        const access = await getAccessProfile(ctx);
        if (!access?.isAuthorized || !access?.isAdmin) {
            await ctx.reply('❌ Access denied. Staging evidence is available to administrators only.');
            return;
        }
        const data = await getSpekoInboundReadiness(
            httpClient,
            config.apiUrl,
            { [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
                config.admin.namedApiTokensByTelegramUserId,
                ctx.from?.id,
                config.admin.apiToken,
            ) },
        );
        await ctx.reply(formatSpekoInboundAssignment(data || {}));
    } catch (error) {
        if (error.response?.data?.provider_assignment) {
            await ctx.reply(formatSpekoInboundAssignment(error.response.data));
        } else {
            await ctx.reply('⚠️ Staging inbound assignment is unavailable. No number or agent changes were made.');
        }
    }
}

function buildProviderConfirmKeyboard(ctx, provider, canApply) {
    const keyboard = new InlineKeyboard();
    if (canApply) {
        keyboard.text('✅ Apply Switch', buildCallbackData(ctx, `PROVIDER_APPLY:${provider}`));
        keyboard.row();
    }
    keyboard.text('↩️ Choose Different', buildCallbackData(ctx, 'PROVIDER_STATUS'));
    keyboard.row().text('⬅️ Main Menu', buildCallbackData(ctx, 'MENU'));
    return keyboard;
}

async function fetchProviderStatus({ force = false, telegramUserId = null } = {}) {
    if (!force && statusCache.value && Date.now() - statusCache.fetchedAt < STATUS_CACHE_TTL_MS) {
        return statusCache.value;
    }
    const status = await getOperatorProviderStatus(httpClient, config.apiUrl, {
        [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
            config.admin.namedApiTokensByTelegramUserId,
            telegramUserId,
            config.admin.apiToken,
        ),
        'Content-Type': 'application/json',
    });
    statusCache.value = status;
    statusCache.fetchedAt = Date.now();
    return status;
}

function formatProviderError(error, actionLabel) {
    const authMessage = httpClient.getUserMessage(error, null);
    if (authMessage && (error.response?.status === 401 || error.response?.status === 403)) {
        return `❌ Failed to ${actionLabel}: ${escapeMarkdown(authMessage)}`;
    }
    if (error.response) {
        const details = error.response.data?.details || error.response.data?.error || error.response.statusText;
        return `❌ Failed to ${actionLabel}: ${escapeMarkdown(details || 'Unknown error')}`;
    }
    if (error.request) {
        return '❌ No response from provider API. Please check the server.';
    }
    return `❌ Error: ${escapeMarkdown(error.message || 'Unknown error')}`;
}

async function updateProvider(provider, telegramUserId = null) {
    const response = await httpClient.post(
        null,
        `${config.apiUrl}/admin/provider`,
        { provider },
        {
            timeout: 15000,
            headers: {
                [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
                    config.admin?.namedApiTokensByTelegramUserId,
                    telegramUserId,
                    config.admin.apiToken,
                ),
                'Content-Type': 'application/json',
            },
        }
    );
    return response.data;
}

async function renderProviderMenu(ctx, { status, notice, forceRefresh = false } = {}) {
    try {
        let resolvedStatus = status;
        let cachedNotice = null;
        if (!resolvedStatus) {
            try {
                resolvedStatus = await fetchProviderStatus({ force: forceRefresh, telegramUserId: ctx.from?.id });
            } catch (error) {
                if (statusCache.value) {
                    resolvedStatus = statusCache.value;
                    cachedNotice = '⚠️ Showing cached provider status (API unavailable).';
                } else {
                    throw error;
                }
            }
        }
        const { supported, active } = normalizeProviders(resolvedStatus);
        const keyboard = buildProviderKeyboard(ctx, active, supported);
        let message = formatProviderStatus(resolvedStatus);
        const notices = [notice, cachedNotice].filter(Boolean);
        if (notices.length) {
            message = `${notices.join('\n')}\n\n${message}`;
        }
        message += '\n\nTap a provider below to review readiness before switching.';
        await renderMenu(ctx, message, keyboard, { parseMode: 'Markdown' });
    } catch (error) {
        console.error('Provider status command error:', error);
        await ctx.reply(formatProviderError(error, 'fetch provider status'));
    }
}

async function renderProviderConfirm(ctx, requestedProvider) {
    try {
        const status = await fetchProviderStatus({ force: true, telegramUserId: ctx.from?.id });
        const { supported, active } = normalizeProviders(status);
        const normalized = String(requestedProvider || '').toLowerCase();
        if (!normalized || !supported.includes(normalized)) {
            const options = supported.map((item) => `• /provider ${item}`).join('\n');
            await ctx.reply(
                `❌ Unsupported provider "${escapeMarkdown(requestedProvider || '')}".\n\nUsage:\n• /provider status\n${options}`
            );
            return;
        }

        let callReady = getProviderReadiness(status, 'call', normalized);
        let preflightNotice = null;
        if (callReady === null) {
            try {
                const preflight = await getProviderPreflight(httpClient, null, config.apiUrl, {
                    channel: 'call', provider: normalized, network: 1,
                }, {
                    timeout: 20000,
                    headers: {
                        [ADMIN_HEADER_NAME]: getAdminTokenForTelegramUser(
                            config.admin.namedApiTokensByTelegramUserId,
                            ctx.from?.id,
                            config.admin.apiToken,
                        ),
                    },
                });
                callReady = preflight.data?.success === true;
                preflightNotice = callReady
                    ? '✅ Live provider preflight passed.'
                    : '⚠️ Live provider preflight failed. Switching is blocked.';
            } catch (error) {
                callReady = false;
                preflightNotice = '⚠️ Provider readiness is unknown and preflight could not complete. Switching is blocked.';
            }
        }
        const smsReady = getProviderReadiness(status, 'sms', normalized);
        const emailReady = getProviderReadiness(status, 'email', normalized);
        const canApply = callReady === true;
        const lines = [
            buildLine('•', 'Current call provider', active.toUpperCase()),
            buildLine('•', 'Selected provider', normalized.toUpperCase()),
            buildLine('•', 'Call readiness', callReady === false ? '⚠️ Not ready' : '✅ Ready'),
            buildLine('•', 'SMS readiness', smsReady === false ? '⚠️ Not ready' : (smsReady === true ? '✅ Ready' : '— Unknown')),
            buildLine('•', 'Email readiness', emailReady === false ? '⚠️ Not ready' : (emailReady === true ? '✅ Ready' : '— Unknown')),
            '',
            preflightNotice,
            canApply
                ? 'Apply switch when ready.'
                : 'Switch blocked: selected call provider is not ready.'
        ].filter(Boolean);
        const message = section('🛡️ Confirm Provider Switch', lines);
        const keyboard = buildProviderConfirmKeyboard(ctx, normalized, canApply);
        await renderMenu(ctx, message, keyboard, { parseMode: 'Markdown' });
    } catch (error) {
        console.error('Provider confirm command error:', error);
        await ctx.reply(formatProviderError(error, 'load provider confirmation'));
    }
}

async function ensureAuthorizedAdmin(ctx) {
    const fromId = ctx.from?.id;
    if (!fromId) {
        await ctx.reply('❌ Missing sender information.');
        return { user: null, isAdminUser: false };
    }
    const access = await getAccessProfile(ctx);
    if (!access?.isAuthorized) {
        await ctx.reply('❌ Access denied. Your account is not authorized for this action.');
        return { user: null, isAdminUser: false };
    }
    if (!access.isAdmin) {
        await ctx.reply('❌ Access denied. This action is available to administrators only.');
        return { user: access.user || null, isAdminUser: false };
    }

    return { user: access.user || null, isAdminUser: true };
}

async function handleProviderSwitch(ctx, requestedProvider) {
    try {
        const status = await fetchProviderStatus({ telegramUserId: ctx.from?.id });
        const { supported } = normalizeProviders(status);
        const normalized = String(requestedProvider || '').toLowerCase();
        if (!normalized || !supported.includes(normalized)) {
            const options = supported.map((item) => `• /provider ${item}`).join('\n');
            await ctx.reply(
                `❌ Unsupported provider "${escapeMarkdown(requestedProvider || '')}".\n\nUsage:\n• /provider status\n${options}`
            );
            return;
        }

        const result = await updateProvider(normalized, ctx.from?.id);
        const refreshed = await fetchProviderStatus({ force: true, telegramUserId: ctx.from?.id });
        const activeLabel = (refreshed.provider || normalized).toUpperCase();
        const notice = result.changed === false
            ? `ℹ️ Provider already set to *${activeLabel}*.`
            : `✅ Call provider set to *${activeLabel}*.`;
        await renderProviderMenu(ctx, { status: refreshed, notice });
    } catch (error) {
        console.error('Provider switch command error:', error);
        await ctx.reply(formatProviderError(error, 'update provider'));
    }
}

function registerProviderCommand(bot) {
    bot.command('provider', async (ctx) => {
        const text = ctx.message?.text || '';
        const args = text.split(/\s+/).slice(1);
        const requestedAction = (args[0] || '').toLowerCase();

        const { isAdminUser } = await ensureAuthorizedAdmin(ctx);
        if (!isAdminUser) {
            return;
        }

        try {
            if (!requestedAction || requestedAction === 'status') {
                await renderProviderMenu(ctx, { forceRefresh: true });
                return;
            }

            await handleProviderSwitch(ctx, requestedAction);
        } catch (error) {
            console.error('Failed to manage provider via Telegram command:', error);
            await ctx.reply(formatProviderError(error, 'update provider'));
        }
    });
}

function initializeProviderCommand(bot) {
    registerProviderCommand(bot);
}

module.exports = initializeProviderCommand;
module.exports.registerProviderCommand = registerProviderCommand;
module.exports.fetchProviderStatus = fetchProviderStatus;
module.exports.updateProvider = updateProvider;
module.exports.formatProviderStatus = formatProviderStatus;
module.exports.handleProviderSwitch = handleProviderSwitch;
module.exports.renderProviderMenu = renderProviderMenu;
module.exports.renderProviderConfirm = renderProviderConfirm;
module.exports.buildProviderKeyboard = buildProviderKeyboard;
module.exports.spekoSupportReferenceFlow = spekoSupportReferenceFlow;
module.exports.showSpekoToolReadiness = showSpekoToolReadiness;
module.exports.showSpekoInboundAssignment = showSpekoInboundAssignment;
module.exports.buildCallReadinessMap = buildCallReadinessMap;
module.exports.getProviderReadiness = getProviderReadiness;
module.exports.buildProviderConfirmKeyboard = buildProviderConfirmKeyboard;
module.exports.SUPPORTED_PROVIDERS = SUPPORTED_PROVIDERS;
module.exports.ADMIN_HEADER_NAME = ADMIN_HEADER_NAME;
