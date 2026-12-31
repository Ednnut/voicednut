const config = require('../config');
const httpClient = require('../utils/httpClient');
const { InlineKeyboard } = require('grammy');
const { startOperation, ensureOperationActive, registerAbortController } = require('../utils/sessionState');
const {
    renderMenu,
    escapeMarkdown,
    buildLine,
    section,
    sendEphemeral,
    buildBackToMenuKeyboard,
    cancelledMessage,
    setupStepMessage
} = require('../utils/ui');
const { buildCallbackData } = require('../utils/actions');
const { getAccessProfile } = require('../utils/capabilities');
const { formatCallQaLines } = require('../utils/callQa');
const { formatSpekoFeatureLines } = require('../utils/callFeatureStatus');
const { getCallTimeline } = require('../utils/callTimelineApi');
const { getCallLogDetails, listCallLogCalls, searchCallLog } = require('../utils/callLogApi');

const CANCEL_KEYWORDS = new Set(['cancel', 'exit', 'quit']);

function isCancelInput(value) {
    return CANCEL_KEYWORDS.has(String(value || '').trim().toLowerCase());
}

function parseRecentFilter(input = '') {
    const trimmed = String(input || '').trim();
    if (!trimmed) return null;
    const looksLikePhone = /^[+\d\s().-]+$/.test(trimmed);
    if (looksLikePhone) {
        return { phone: trimmed };
    }
    return { status: trimmed };
}

async function fetchRecentCalls(ctx, ensureActive, { limit = 10, filter } = {}) {
    const filterParams = parseRecentFilter(filter);
    return guardedRequest(ctx, ensureActive, (signal) => listCallLogCalls(
        httpClient,
        config.apiUrl,
        { limit, params: { limit, ...(filterParams || {}) }, signal },
    ));
}

async function guardedRequest(ctx, ensureActive, request) {
    const controller = new AbortController();
    const release = registerAbortController(ctx, controller);
    try {
        const response = await request(controller.signal);
        if (typeof ensureActive === 'function') {
            ensureActive();
        }
        return response;
    } finally {
        release();
    }
}

function guardedGet(ctx, ensureActive, url, options = {}) {
    return guardedRequest(ctx, ensureActive, (signal) => httpClient.get(null, url, {
        timeout: 12000,
        signal,
        ...options
    }));
}

async function guardedCallTimelineGet(ctx, ensureActive, callSid, options) {
    const controller = new AbortController();
    const release = registerAbortController(ctx, controller);
    try {
        const response = await getCallTimeline(httpClient, config.apiUrl, callSid, {
            ...options,
            signal: controller.signal
        });
        if (typeof ensureActive === 'function') {
            ensureActive();
        }
        return response;
    } finally {
        release();
    }
}

function buildCalllogMenuKeyboard(ctx) {
    return new InlineKeyboard()
        .text('🕒 Recent Calls', buildCallbackData(ctx, 'CALLLOG_RECENT'))
        .text('🔍 Search', buildCallbackData(ctx, 'CALLLOG_SEARCH'))
        .row()
        .text('📄 Call Details', buildCallbackData(ctx, 'CALLLOG_DETAILS'))
        .text('🧾 Recent Events', buildCallbackData(ctx, 'CALLLOG_EVENTS'))
        .row()
        .text('⬅️ Main Menu', buildCallbackData(ctx, 'MENU'));
}

function buildCalllogLimitedKeyboard(ctx) {
    const adminUsername = (config.admin.username || '').replace(/^@/, '');
    const keyboard = new InlineKeyboard()
        .text('ℹ️ Help', buildCallbackData(ctx, 'HELP'))
        .text('⬅️ Main Menu', buildCallbackData(ctx, 'MENU'));
    if (adminUsername) {
        keyboard.row().url('📱 Request Access', `https://t.me/${adminUsername}`);
    }
    return keyboard;
}

function buildCalllogResultKeyboard(ctx) {
    return buildBackToMenuKeyboard(ctx, {
        backAction: 'CALLLOG',
        backLabel: '⬅️ Back to Call Log'
    });
}

async function replyCalllogUnauthorized(ctx) {
    await ctx.reply('❌ Access denied. Your account is not authorized for this action.', {
        reply_markup: buildCalllogResultKeyboard(ctx)
    });
}

async function renderCalllogMenu(ctx) {
    const access = await getAccessProfile(ctx);
    const isAuthorized = Boolean(access.isAuthorized);
    startOperation(ctx, 'calllog-menu');
    const keyboard = isAuthorized
        ? buildCalllogMenuKeyboard(ctx)
        : buildCalllogLimitedKeyboard(ctx);
    const title = isAuthorized ? '📜 *Call Log*' : '🔒 *Call Log (Access limited)*';
    const lines = [
        isAuthorized ? 'Choose an action to explore call history.' : 'Call log actions require approved account access.',
        isAuthorized ? 'Search by phone, call ID, status, or date.' : 'Use the Request Access button to unlock call history tools.',
        isAuthorized ? 'Authorized access enabled.' : 'Limited access mode is active.'
    ].filter(Boolean);
    await renderMenu(ctx, `${title}\n${lines.join('\n')}`, keyboard, { parseMode: 'Markdown' });
}

async function calllogRecentFlow(conversation, ctx) {
    const opId = startOperation(ctx, 'calllog-recent');
    const ensureActive = () => ensureOperationActive(ctx, opId);
    try {
        const access = await getAccessProfile(ctx);
        ensureActive();
        if (!access.isAuthorized) {
            await replyCalllogUnauthorized(ctx);
            return;
        }

        await ctx.reply(setupStepMessage('Call Log - Recent Calls', [
            'Enter limit (max 30) with an optional filter (status or phone).',
            'Example: `15 completed` or `20 +1234567890`.',
            'Type `cancel` to stop.'
        ]), {
            parse_mode: 'Markdown'
        });
        const update = await conversation.wait();
        ensureActive();
        const raw = update?.message?.text?.trim() || '';
        if (isCancelInput(raw)) {
            await ctx.reply(cancelledMessage('Call log lookup', 'Use /calllog to run another query.'), {
                parse_mode: 'Markdown',
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }
        const parts = raw.split(/\s+/).filter(Boolean);
        const parsedLimit = parseInt(parts[0], 10);
        const limit = Number.isFinite(parsedLimit)
            ? Math.max(1, Math.min(parsedLimit, 30))
            : 10;
        const filter = parts.slice(1).join(' ');

        const { calls, filtered } = await fetchRecentCalls(ctx, ensureActive, { limit, filter });
        if (!calls.length) {
            await ctx.reply('ℹ️ No recent calls found.', {
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }

        const lines = calls.map((call) => {
            const status = call.status || 'unknown';
            const when = new Date(call.created_at).toLocaleString();
            const duration = call.duration ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, '0')}` : 'N/A';
            const provider = String(call.provider || call.provider_name || '').trim();
            return [
                `• ${escapeMarkdown(call.call_sid || 'unknown')} (${escapeMarkdown(status)})`,
                `📞 ${escapeMarkdown(call.phone_number || 'N/A')}`,
                provider ? `📡 ${escapeMarkdown(provider.toUpperCase())}` : null,
                `⏱️ ${duration} | 🕒 ${escapeMarkdown(when)}`
            ].filter(Boolean).join('\n');
        });

        const header = filter && !filtered
            ? 'ℹ️ Filter unavailable on this API; showing latest calls.\n\n'
            : '';
        await ctx.reply(`${header}${lines.join('\n\n')}`, {
            parse_mode: 'Markdown',
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    } catch (error) {
        await ctx.reply(httpClient.getUserMessage(error, 'Failed to fetch recent calls.'), {
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    }
}

async function calllogSearchFlow(conversation, ctx) {
    const opId = startOperation(ctx, 'calllog-search');
    const ensureActive = () => ensureOperationActive(ctx, opId);
    try {
        const access = await getAccessProfile(ctx);
        ensureActive();
        if (!access.isAuthorized) {
            await replyCalllogUnauthorized(ctx);
            return;
        }
        await ctx.reply(setupStepMessage('Call Log - Search', [
            'Enter a search term (phone number, call SID, status, or transcript words).',
            'Type `cancel` to stop.'
        ]), {
            parse_mode: 'Markdown'
        });
        const update = await conversation.wait();
        ensureActive();
        const query = update?.message?.text?.trim();
        if (isCancelInput(query)) {
            await ctx.reply(cancelledMessage('Call log search', 'Use /calllog to run another search.'), {
                parse_mode: 'Markdown',
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }
        if (!query || query.length < 2) {
            await ctx.reply('❌ Please provide at least 2 characters.');
            return;
        }

        await sendEphemeral(ctx, '🔍 Searching call log…');
        const res = await guardedRequest(ctx, ensureActive, (signal) => searchCallLog(
            httpClient,
            config.apiUrl,
            query,
            { limit: 10, signal },
        ));
        const results = Array.isArray(res.results) ? res.results : [];
        if (!results.length) {
            await ctx.reply('ℹ️ No matches found.', {
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }

        const lines = results.slice(0, 5).map((c) => {
            const status = c.status || 'unknown';
            const when = new Date(c.created_at).toLocaleString();
            const provider = c.provider ? `\n📡 ${escapeMarkdown(String(c.provider).toUpperCase())}` : '';
            const matchingText = c.matching_text
                ? `\n🔎 ${escapeMarkdown(String(c.matching_text).slice(0, 200))}`
                : '';
            return `• ${escapeMarkdown(c.call_sid || 'unknown')} (${escapeMarkdown(status)})\n📞 ${escapeMarkdown(c.phone_number || 'N/A')}${provider}\n🕒 ${escapeMarkdown(when)}${matchingText}`;
        });
        await ctx.reply(lines.join('\n\n'), {
            parse_mode: 'Markdown',
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    } catch (error) {
        await ctx.reply(httpClient.getUserMessage(error, 'Search failed. Please try again later.'), {
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    }
}

async function calllogDetailsFlow(conversation, ctx) {
    const opId = startOperation(ctx, 'calllog-details');
    const ensureActive = () => ensureOperationActive(ctx, opId);
    try {
        const access = await getAccessProfile(ctx);
        ensureActive();
        if (!access.isAuthorized) {
            await replyCalllogUnauthorized(ctx);
            return;
        }
        await ctx.reply(setupStepMessage('Call Log - Call Details', [
            'Enter the call SID to view detailed status and summary.',
            'Type `cancel` to stop.'
        ]), {
            parse_mode: 'Markdown'
        });
        const update = await conversation.wait();
        ensureActive();
        const callSid = update?.message?.text?.trim();
        if (isCancelInput(callSid)) {
            await ctx.reply(cancelledMessage('Call details lookup', 'Use /calllog to view another call.'), {
                parse_mode: 'Markdown',
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }
        if (!callSid) {
            await ctx.reply('❌ Call SID is required.');
            return;
        }

        const res = await guardedRequest(ctx, ensureActive, (signal) => getCallLogDetails(
            httpClient,
            config.apiUrl,
            callSid,
            { signal },
        ));
        const call = res.call || res;
        if (!call) {
            await ctx.reply('❌ Call not found.', {
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }

        const duration = call.duration ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, '0')}` : 'N/A';
        const lines = [
            buildLine('🆔', 'Call', escapeMarkdown(call.call_sid || callSid)),
            buildLine('📞', 'Phone', escapeMarkdown(call.phone_number || 'N/A')),
            buildLine('📊', 'Status', escapeMarkdown(call.status || 'unknown')),
            buildLine('⏱️', 'Duration', escapeMarkdown(duration)),
            buildLine('🕒', 'Started', escapeMarkdown(call.created_at ? new Date(call.created_at).toLocaleString() : 'N/A'))
        ];
        if (call.call_summary) {
            lines.push(`📝 ${escapeMarkdown(call.call_summary.slice(0, 300))}${call.call_summary.length > 300 ? '…' : ''}`);
        }
        const report = res.speko_report;
        const featureLines = formatSpekoFeatureLines(res.speko_features);
        if (report) {
            if (report.summary && report.summary !== call.call_summary) {
                lines.push(`🧾 ${escapeMarkdown(report.summary.slice(0, 300))}${report.summary.length > 300 ? '…' : ''}`);
            }
            if (report.outcome || report.contact) {
                lines.push(buildLine('📋', 'Outcome', escapeMarkdown([report.outcome, report.contact].filter(Boolean).join(' · '))));
            }
            if (!res.speko_features?.recording && (report.recording_available || report.recording_status)) {
                const recording = report.recording_available
                    ? `Available${report.recording_status ? ` (${report.recording_status})` : ''}`
                    : (report.recording_status || 'Not available');
                lines.push(buildLine('🎙️', 'Recording', escapeMarkdown(recording)));
            }
        }
        lines.push(...featureLines);
        lines.push(...formatCallQaLines(res.qa));
        const timeline = Array.isArray(res.status_timeline) ? res.status_timeline : [];
        if (timeline.length) {
            const timelineLines = timeline.slice(0, 5).map((entry) => {
                const state = String(entry?.state || '').replace(/[\r\n]/g, ' ').slice(0, 60);
                const status = String(entry?.status || '').replace(/[\r\n]/g, ' ').slice(0, 32);
                const time = entry?.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : '';
                return state ? `• ${escapeMarkdown(state)}${status ? `: ${escapeMarkdown(status)}` : ''}${time ? ` · ${escapeMarkdown(time)}` : ''}` : null;
            }).filter(Boolean);
            if (timelineLines.length) lines.push(`🧭 *Recent status events*\n${timelineLines.join('\n')}`);
        }
        const transcripts = Array.isArray(res.transcripts) ? res.transcripts : [];
        if (transcripts.length) {
            const preview = transcripts.slice(0, 4).map((entry) => {
                const speaker = String(entry.speaker || '').toLowerCase() === 'ai' ? 'Agent' : 'Customer';
                const message = String(entry.message || '').replace(/\s+/g, ' ').trim();
                return message ? `• ${speaker}: ${escapeMarkdown(message.slice(0, 180))}${message.length > 180 ? '…' : ''}` : null;
            }).filter(Boolean);
            if (preview.length) lines.push(`🗣️ *Transcript*\n${preview.join('\n')}`);
            if (res.transcript_pagination?.has_more) {
                const total = Number(res.transcript_count);
                const totalLabel = Number.isSafeInteger(total) ? total : `${transcripts.length}+`;
                lines.push(`Showing ${preview.length} of ${totalLabel} transcript entries in this bounded page.`);
            } else if (transcripts.length > preview.length) {
                lines.push(`Showing ${preview.length} of ${transcripts.length} transcript entries.`);
            }
        }
        const repeatPhone = String(call.phone_number || '').trim();
        let repeatKeyboard = buildCalllogResultKeyboard(ctx);
        if (repeatPhone) {
            ctx.session.callAgainPrefill = {
                phoneNumber: repeatPhone,
                victimName: '',
                sourceCallSid: String(call.call_sid || callSid),
                updatedAt: Date.now(),
            };
            repeatKeyboard = new InlineKeyboard()
                .text('🔁 Call again', buildCallbackData(ctx, 'CALL_AGAIN'))
                .row()
                .text('⬅️ Back to Call Log', buildCallbackData(ctx, 'CALLLOG'));
        }
        await ctx.reply(section('📄 Call Details', lines), {
            parse_mode: 'Markdown',
            reply_markup: repeatKeyboard
        });
    } catch (error) {
        await ctx.reply(httpClient.getUserMessage(error, 'Failed to fetch call details.'), {
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    }
}

async function calllogEventsFlow(conversation, ctx) {
    const opId = startOperation(ctx, 'calllog-events');
    const ensureActive = () => ensureOperationActive(ctx, opId);
    try {
        const access = await getAccessProfile(ctx);
        ensureActive();
        if (!access.isAuthorized) {
            await replyCalllogUnauthorized(ctx);
            return;
        }
        await ctx.reply(setupStepMessage('Call Log - Recent Events', [
            'Enter the call SID to view the most recent call events.',
            'Type `cancel` to stop.'
        ]), {
            parse_mode: 'Markdown'
        });
        const update = await conversation.wait();
        ensureActive();
        const callSid = update?.message?.text?.trim();
        if (isCancelInput(callSid)) {
            await ctx.reply(cancelledMessage('Call events lookup', 'Use /calllog to review another call event stream.'), {
                parse_mode: 'Markdown',
                reply_markup: buildCalllogResultKeyboard(ctx)
            });
            return;
        }
        if (!callSid) {
            await ctx.reply('❌ Call SID is required.');
            return;
        }

        let offset = 0;
        let pageNumber = 0;
        while (true) {
            ensureActive();
            const res = await guardedCallTimelineGet(ctx, ensureActive, callSid, {
                limit: 8,
                offset,
                telegramChatId: String(ctx.from?.id || '')
            });
            const events = Array.isArray(res.events) ? res.events : [];
            if (!events.length) {
                await ctx.reply(pageNumber === 0 ? 'ℹ️ No recent events found.' : 'ℹ️ No older events found.', {
                    reply_markup: buildCalllogResultKeyboard(ctx)
                });
                return;
            }

            const lines = events.slice(0, 8).map((event) => {
                const when = event.timestamp ? new Date(event.timestamp).toLocaleString() : 'unknown time';
                const type = String(event.event_type || 'event').replace(/[\r\n]/g, ' ').slice(0, 60);
                const speaker = event.event_type === 'transcript'
                    ? (event.speaker === 'ai' ? 'Agent' : event.speaker === 'user' ? 'Customer' : '')
                    : '';
                const status = String(event.status || '').replace(/[\r\n]/g, ' ').slice(0, 32);
                const provider = String(event.provider || '').replace(/[\r\n]/g, ' ').slice(0, 32);
                const duration = event.event_type === 'usage_updated' && Number.isSafeInteger(event.duration_seconds)
                    ? `${event.duration_seconds}s`
                    : '';
                const digitCount = event.event_type === 'dtmf_received' && Number.isSafeInteger(event.digit_count)
                    ? `${event.digit_count} digits`
                    : '';
                return `• ${escapeMarkdown(type)}${speaker ? ` (${escapeMarkdown(speaker)})` : ''}${status ? ` — ${escapeMarkdown(status)}` : ''}${duration ? ` · ${escapeMarkdown(duration)}` : ''}${digitCount ? ` · ${escapeMarkdown(digitCount)}` : ''}${provider ? ` · ${escapeMarkdown(provider)}` : ''} · ${escapeMarkdown(when)}`;
            });
            const pagination = res.pagination;
            const nextOffset = Number(pagination?.next_offset);
            const hasMore = pagination?.has_more === true && Number.isSafeInteger(nextOffset) && nextOffset > offset;
            if (!hasMore) {
                if (pagination?.truncated === true) {
                    lines.push('Timeline reached the maximum supported history window.');
                }
                await ctx.reply(section(pageNumber === 0 ? '🧾 Recent Events' : '🧾 Older Events', lines), {
                    parse_mode: 'Markdown',
                    reply_markup: buildCalllogResultKeyboard(ctx)
                });
                return;
            }

            lines.push('Reply `more` to load older events, or `done` to finish.');
            await ctx.reply(section(pageNumber === 0 ? '🧾 Recent Events' : '🧾 Older Events', lines), {
                parse_mode: 'Markdown'
            });
            while (true) {
                const navigation = String((await conversation.wait())?.message?.text || '').trim().toLowerCase();
                ensureActive();
                if (navigation === 'more') break;
                if (navigation === 'done' || isCancelInput(navigation)) {
                    await ctx.reply('✅ Timeline review finished.', {
                        reply_markup: buildCalllogResultKeyboard(ctx)
                    });
                    return;
                }
                await ctx.reply('Reply `more` to load older events, or `done` to finish.', {
                    parse_mode: 'Markdown'
                });
            }
            offset = nextOffset;
            pageNumber += 1;
        }
    } catch (error) {
        await ctx.reply(httpClient.getUserMessage(error, 'Failed to fetch recent events.'), {
            reply_markup: buildCalllogResultKeyboard(ctx)
        });
    }
}

function registerCalllogCommand(bot) {
    bot.command('calllog', async (ctx) => {
        try {
            await renderCalllogMenu(ctx);
        } catch (error) {
            await ctx.reply(httpClient.getUserMessage(error, 'Could not open call log.'));
        }
    });
}

module.exports = {
    renderCalllogMenu,
    calllogRecentFlow,
    calllogSearchFlow,
    calllogDetailsFlow,
    calllogEventsFlow,
    registerCalllogCommand,
    guardedCallTimelineGet
};
