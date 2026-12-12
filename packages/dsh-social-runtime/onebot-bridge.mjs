// Adapted from dsh-napcat 0.3.32, Copyright (c) 2026 dsh-napcat contributors.
// MIT license retained in ONEBOT_THIRD_PARTY.md.
import {handleAccountLink} from './account-links.mjs';
import { modelSelection, socialCall } from './model-route.mjs';
import { mkdir } from 'node:fs/promises';
import { conversationPath } from './conversation-paths.mjs';
import { chatRefOf, validChatRef, allowAccess, sessionIdForChat } from './onebot-chat.mjs';
import { findKeyword, mentions, repliesToAny, segmentsOf, titleFrom, toText } from './onebot-text.mjs';
import { faceFor } from './onebot-faces.mjs';
import { resolveInboundMedia, packLocalImage } from './onebot-media.mjs';
import { rememberCollectionRequest, collectionRecall } from './collection-sources.mjs';
import { isMusicRecognitionText } from './music-recognition-tool.mjs';
import { classifyMusicSegment } from './music-recognition-media.mjs';
import { QQRecallSurface } from './qq-recall-surface.mjs';
import { QQDocuments } from './qq-documents.mjs';

const POKE_WINDOW_MS = 60_000;
const POKE_HINT = '\n[本轮 QQ 动作] 当前发言人刚用 QQ 的“戳一戳”戳了你。动作没有附言，结合这次发言决定要不要回应。';

function asksToIdentifyMusic(bridge, parts, selfId) {
    if (bridge.social.cfg?.controls?.musicRecognitionEnabled !== true || parts.length > 128) return false;
    if (!parts.some(s => classifyMusicSegment(s) || (s.type === 'reply' && /^-?\d{1,24}$/.test(String(s.data?.id))))) return false;
    if (parts.some(s => s.type === 'forward' || (s.type === 'at' && String(s.data?.qq) !== selfId))) return false;
    const literal = parts.filter(s => s.type === 'text').map(s => s.data?.text ?? '').join('');
    return isMusicRecognitionText(literal, bridge.social.identity?.botAliases);
}

export class OneBotBridge {
    chats = new Map(); bySession = new Map(); sessionSuffixes = new Map();
    personas = new Map(); personaBySession = new Map();
    proactiveStates = new Map(); pendingProactive = new Set(); mutedUntil = new Map();
    recentPokes = new Map();
    recallSurface = new QQRecallSurface(this);
    documents = new QQDocuments(this);
    recentFaceIds = []; repliesSinceMeme = new Map(); selfQqCache = '';
    stopped = false;
    constructor(opts) {
        this.opts = opts;
        this.sdk = opts.sdk;
        // Compatibility read hook only. installBridge binds it to SocialStore;
        // there is no inherited/upstream memory backend or archive writer.
        this.mem = { readRecent: async () => [] };
    }
    async loadSdk() {
        if (this.sdk) return this.sdk;
        const [agent, llm, session] = await Promise.all([import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-llm'), import('@deepseek-ai/dsh-session')]);
        this.sdk = { installModelSelection: agent.installModelSelection, createUserMessage: llm.createUserMessage, makeSessionId: session.SessionId };
        return this.sdk;
    }
    start() {
        if (!this.social) throw new Error('SOCIAL_CORE_REQUIRED');
        this.stopped = false;
        if (!this.sessionEventOff) this.sessionEventOff = this.opts.ctx.on('session/event', (session, event) => this.onSessionEvent(session, event));
    }
    async stop() {
        this.stopped = true; this.sessionEventOff?.(); this.sessionEventOff = undefined;
        this.recentPokes.clear();
        for (const chat of this.chats.values()) clearTimeout(chat.startTimer);
        await Promise.allSettled([...this.pendingChats.values()]);
        const states = [...this.chats.values()]; this.chats.clear(); this.bySession.clear(); this.personaBySession.clear();
        await Promise.allSettled(states.map(state => state.dispose()));
    }
    debugLog() { /* No raw message, media URL or model text is written here. */ }
    async handleEvent(event) { if (!this.stopped && this.opts.config.enabled && this.social) return this.handleEventInner(event); }
    async handleEventInner(event) {
        const ref = event?.post_type === 'message' ? chatRefOf(event) : undefined;
        if (!ref) return this.handleBoundEventInner(event);
        while (this.socialSwitches.has(ref.key)) await this.socialSwitches.get(ref.key);
        if (this.stopped) return;
        this.socialInbound.set(ref.key, (this.socialInbound.get(ref.key) ?? 0) + 1);
        try { return await this.handleBoundEventInner(event); }
        finally { const n = this.socialInbound.get(ref.key) - 1; if (!n) this.socialInbound.delete(ref.key); else this.socialInbound.set(ref.key, n); }
    }
    async handleBoundEventInner(event) {
        if (this.stopped || !this.opts.config.enabled || !this.social) return;
        this.documents.groupUpload(event);
        if (event.post_type === 'notice' && event.notice_type === 'notify' && event.sub_type === 'poke') {
            this.rememberPoke(event);
            return;
        }
        const recall = collectionRecall(this, event);
        if (recall) {
            this.social.videoNotice(event);
            await this.social.revokeCollectionSource?.(recall);
        }
        if (event.post_type === 'notice' && event.notice_type === 'group_ban' && /^[1-9]\d{4,14}$/.test(String(event.group_id ?? '')) &&
            String(event.user_id ?? '') === (this.opts.conn.selfId || this.opts.config.botQQ)) {
            const seconds = Number(event.duration);
            if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 2678400) {
                const key = 'group:' + event.group_id;
                if (seconds === 0) this.mutedUntil.delete(key); else this.mutedUntil.set(key, Date.now() + seconds * 1000);
            }
        }
        if (event.post_type !== 'message') return;
        const ref = chatRefOf(event); if (!ref) return;
        const selfId = this.opts.conn.selfId || this.opts.config.botQQ;
        if (!selfId || String(event.user_id) === selfId || !allowAccess(this.opts.config, ref, String(event.user_id))) return;
        // Bind in transport order, before media/quote resolution can let a later message overtake this one.
        const poke = this.recentPokes.get(ref.key + '/' + event.user_id);
        const messageId = String(event.message_id ?? '');
        if (poke && !poke.messageId && /^-?\d{1,24}$/.test(messageId) &&
            Number(event.time) * 1000 >= poke.at && Date.now() < poke.until &&
            String(event.self_id) === poke.self && !this.social.sourceCache?.has(ref.key + ':' + messageId)) {
            poke.messageId = messageId;
        }
        const msg = { ...event, message: segmentsOf(event.message) };
        const accountLink = handleAccountLink(this,ref,msg);
        if (accountLink) { await accountLink; return; }
        const document = this.documents.handle(ref, msg, selfId);
        if (document) { await document; return; }
        const musicRequest = asksToIdentifyMusic(this, msg.message, selfId);
        let rawText = toText(msg.message, selfId);
        rawText = await this.social.prepareInbound(ref, msg, rawText, {musicRequest});
        if (this.stopped) return;
        const captured = this.social.capture(ref, msg, rawText);
        if (!captured) return;
        if (poke && poke.messageId === messageId && captured.id) poke.message = captured.id;
        const keyword = findKeyword(this.social.routingText(msg, rawText), this.opts.config.triggerKeywords);
        if (ref.kind === 'group') {
            const recent = this.chats.get(ref.key)?.recentReplyIds ?? [];
            const directHit = mentions(msg.message, selfId) || repliesToAny(msg.message, recent) || keyword !== undefined;
            if (!this.social.addressed(ref, msg, directHit)) {
                if (this.opts.config.proactiveEnabled) void this.maybeInterject(ref);
                return;
            }
        }
        const bondQuery = this.social.answerBondQuery?.(ref, captured);
        if (bondQuery) return bondQuery;
        rememberCollectionRequest(this, ref, msg, captured);
        const chat = await this.ensureChat(ref);
        const media = await this.resolveInboundMedia(msg, chat, {musicRequest});
        if (this.stopped) return;
        const text = [rawText.replace(/\[图片\]/g, '').replace(/\n{2,}/g, '\n').trim(), ...media.notes].filter(Boolean).join('\n\n');
        if (!text.trim() && !media.blocks.length) return;
        chat.lastReplyId = String(msg.message_id ?? '');
        return this.dispatch(chat, text || '[图片]', media.blocks, media.parts, msg.message_id);
    }
    rememberPoke(event) {
        const {selfId, connectedAt, connected} = this.opts.conn;
        const self = String(selfId || '');
        const actor = String(event.user_id ?? '');
        if (!/^[1-9]\d{4,14}$/.test(self) || String(event.self_id) !== self || String(event.target_id) !== self ||
            !/^[1-9]\d{4,14}$/.test(actor) || actor === self ||
            (event.sender_id != null && String(event.sender_id) !== actor)) return;
        const group = event.group_id != null && String(event.group_id) !== '0';
        const kind = group ? 'group' : 'private';
        const id = group ? String(event.group_id) : actor;
        const ref = { kind, id, key: kind + ':' + id };
        const now = Date.now(), at = Number(event.time) * 1000;
        if (!Number.isSafeInteger(at) || at <= now - POKE_WINDOW_MS || at > now + 1000 ||
            connected === false || (connectedAt && at < Math.floor(connectedAt / 1000) * 1000) ||
            (event.message_type != null && event.message_type !== kind) ||
            !allowAccess(this.opts.config, ref, actor) || this.socialSwitches.has(ref.key) ||
            this.mutedUntil.get(ref.key) > now) return;
        for (const [key, note] of this.recentPokes) if (note.until <= now) this.recentPokes.delete(key);
        const key = ref.key + '/' + actor;
        const prior = this.recentPokes.get(key);
        if ((prior && prior.connectedAt === connectedAt) || (!prior && this.recentPokes.size >= 256)) return;
        this.recentPokes.set(key, { ref, self, at, connectedAt, until: at + POKE_WINDOW_MS,
            generation: this.social.contextGeneration?.(ref.key) });
    }
    pokeHint(scope, sources) {
        const actor = sources[0]?.qq;
        const note = this.recentPokes.get(scope + '/' + actor);
        if (!note?.message || note.until <= Date.now() || this.socialSwitches.has(scope) || this.mutedUntil.get(scope) > Date.now() ||
            this.opts.conn.connected === false || this.opts.conn.connectedAt !== note.connectedAt || String(this.opts.conn.selfId) !== note.self ||
            note.generation !== this.social.contextGeneration?.(scope) || !allowAccess(this.opts.config, note.ref, actor)) return '';
        return sources.some(s => s.qq === actor && s.id === note.message) ? POKE_HINT : '';
    }
    maybeInterject() { /* Bound exclusively by installBridge. */ }
    keyForSession(id) { return this.bySession.get(id); }
    resolveInboundMedia(msg, chat, options) { return resolveInboundMedia(this, msg, chat, options); }
    socialSwitches = new Map();
    socialInbound = new Map();
    async switchSocialGeneration(ref, generation, commit, isIdle) {
    const key = ref?.key;
    if (!this.social || !['private', 'group'].includes(ref?.kind) || !/^[1-9]\d{4,14}$/.test(String(ref?.id)) ||
        key !== ref.kind + ':' + ref.id || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(generation) ||
        typeof commit !== 'function' || typeof isIdle !== 'function')
        throw new Error('INVALID_CONTEXT_CUTOVER');
    const ready = () => {
        const agent = this.chats.get(key)?.agent;
        return !this.stopped && agent?.status !== 'running' && !agent?.inbox?.nextTurn?.length &&
            !agent?.inbox?.nextStep?.length && !this.socialInbound.has(key) && !this.pendingChats.has(key) && isIdle() === true;
    };
    if (this.socialSwitches.has(key) || !ready()) return false;
    if (this.social.contextGeneration(key) === generation) return true;
    const old = this.chats.get(key);
    let release, fresh, committed = false;
    this.socialSwitches.set(key, new Promise(resolve => { release = resolve; }));
    try {
        // Native maintenance can be active while DSH reports idle.
        if (old) await old.agent.whenIdle();
        if (!ready() || this.chats.get(key) !== old) return false;
        fresh = await this.createChat(ref, generation);
        this.social.validateGenerationAgent(fresh.agent);
        if (!ready() || this.chats.get(key) !== old) return false;
        // No await between the durable change and publishing the new mapping.
        commit();
        committed = true;
        if (old) {
            clearTimeout(old.startTimer);
            const oldId = String(old.agent.session.id);
            this.bySession.delete(oldId);
            this.personaBySession.delete(oldId);
            fresh.recentReplyIds = [...old.recentReplyIds];
            fresh.lastReplyId = old.lastReplyId;
        }
        this.sessionSuffixes.delete(key);
        this.publishSocialChat(fresh);
    }
    finally {
        try {
            const retired = committed ? old : fresh;
            if (retired) await retired.dispose();
        }
        catch { this.opts.log('warn', '旧会话句柄释放失败'); }
        finally {
            this.socialSwitches.delete(key);
            release();
        }
    }
    await this.attachToWorkspace(fresh.cwd, workspaceTitle(ref), fresh.agent.session.id);
    return true;
}
    pendingChats = new Map();
    ensureChat(ref) {
        const barrier = this.socialSwitches.get(ref.key);
        if (barrier) return barrier.then(() => {
            if (this.stopped) throw new Error("SOCIAL_BRIDGE_STOPPED");
            return this.ensureChat(ref);
        });
        if (this.stopped || !this.social || !validChatRef(ref)) return Promise.reject(new Error('SOCIAL_BRIDGE_UNAVAILABLE'));
        const existing = this.chats.get(ref.key);
        if (existing !== undefined)
            return Promise.resolve(existing);
        const inflight = this.pendingChats.get(ref.key);
        if (inflight !== undefined)
            return inflight;
        const job = this.createChat(ref).finally(() => { this.pendingChats.delete(ref.key); });
        this.pendingChats.set(ref.key, job);
        return job;
    }
    async createChat(ref, freshGeneration) {
        const existing = freshGeneration === undefined ? this.chats.get(ref.key) : undefined;
        if (existing !== undefined)
            return existing;
        await this.loadSdk();
        const agents = this.opts.ctx.agents;
        const cwd = await this.cwdFor(ref);
        const generation = freshGeneration ?? this.social?.contextGeneration?.(ref.key);
        if (generation != null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(generation)) throw new Error("INVALID_CONTEXT_GENERATION");
        const suffix = freshGeneration === undefined ? this.sessionSuffixes.get(ref.key) : undefined;
        // 把 cwd 编进会话 id：改过 workspacePath/开关后自然换新会话，不会 resume 到旧 cwd 的半死会话
        const cwdTag = '-social-v1';
        const base = sessionIdForChat(ref.key) + cwdTag + (generation ? '-g' + generation : '');
        let sessionId = this.sdk.makeSessionId(base + (suffix === undefined ? '' : '-' + suffix));
        // 用户归档过这个会话 → 不解除归档（尊重你的意图），改用**确定性**后缀的新会话：
        // -r1、-r2… 逐个试，取第一个没被归档的。这样重启后还是同一个，不会每次换新。
        if (this.isArchived(String(sessionId))) {
            if (freshGeneration !== undefined) throw new Error("CONTEXT_SESSION_COLLISION");
            for (let n = 1; n <= 99; n += 1) {
                const candidate = this.sdk.makeSessionId(base + '-r' + n);
                if (this.isArchived(String(candidate)))
                    continue;
                sessionId = candidate;
                this.sessionSuffixes.set(ref.key, 'r' + n);
                this.opts.log('info', '会话已被归档，改用未归档的会话: ' + String(sessionId));
                break;
            }
        }
        // 宿主注册表里已有活着的 agent（上一轮装配失败/并发场景）→ 直接复用，
        // 否则 resume/create 会撞 "already owned by an active write handle" / "already exists"
        let handle;
        const liveAgent = agents.get?.(String(sessionId));
        if (liveAgent !== undefined) {
            if (freshGeneration !== undefined) throw new Error("CONTEXT_SESSION_COLLISION");
            this.opts.log('info', '复用已存在的 agent: ' + String(sessionId));
            handle = { agent: liveAgent, dispose: async () => undefined };
        }
        const meta = { cwd };
        if (this.opts.config.agentPreset !== '')
            meta.agentPreset = this.opts.config.agentPreset;
        const readSelection = () => modelSelection(this.opts, this.social?.cfg);
        const selected = readSelection();
        const agentOptions = selected ? {provider: selected.provider, model: selected.model} : {};
        const bridge = this;
        const selectionRef = {
            get current() {
                // DSH snapshots this once per assembly, including for an already open QQ session.
                const {provider, model, reasoningEffort} = socialCall(readSelection(), bridge.social?.cfg);
                return {provider, model, ...(reasoningEffort ? {reasoningEffort} : {})};
            },
            assembled: undefined
        };
        // setup：把预设挂进 agent 的 ctx，并安装模型选择（dsh-onebot 同款）
        const presetId = this.opts.config.agentPreset.trim() === '' ? undefined : this.opts.config.agentPreset.trim();
        const presets = this.opts.ctx.agentPresets;
        if (presets?.mount === undefined)
            this.opts.log('warn', '宿主没有 agentPresets 服务（agent 可能没有工具/loop）');
        if (presetId !== 'social' || typeof presets?.mount !== 'function' || !this.social) throw new Error('SOCIAL_PRESET_REQUIRED');
        const setup = async (agentCtx) => {
            if (presets?.mount !== undefined) {
                try {
                    const mounted = await presets.mount(agentCtx, presetId);
                    if (this.social) this.social.secureAgent(agentCtx);
                    this.opts.log('debug', 'agent 已挂预设: ' + String(mounted?.id ?? presetId ?? 'default'));
                }
                catch (error) {
                    this.opts.log('warn', '挂预设失败: ' + describe(error));
                    if (this.social) throw error;
                }
            }
            this.sdk.installModelSelection(agentCtx, selectionRef);
        };
        if (agentOptions.model === undefined) {
            this.opts.log('warn', '没有可用模型，请在 DSH 模型设置选择模型');
        }
        let created = true;
        if (freshGeneration !== undefined) {
            if (presetId !== 'social' || typeof presets?.mount !== 'function' || typeof this.opts.ctx.sessionPersistence?.stat !== 'function')
                throw new Error('CONTEXT_PREFLIGHT_UNAVAILABLE');
            if (await this.opts.ctx.sessionPersistence.stat(sessionId) !== undefined) throw new Error('CONTEXT_SESSION_COLLISION');
            handle = await agents.create({ sessionId, meta, agentOptions, setup });
        }
        else if (handle === undefined) {
            // 照 dsh-onebot：先用 sessionPersistence.stat 探测是否已有持久化日志，避免 create 抛错
            let exists = false;
            const persistence = this.opts.ctx.sessionPersistence;
            if (persistence?.stat !== undefined) {
                try {
                    exists = (await persistence.stat(sessionId)) !== undefined;
                }
                catch {
                    exists = false;
                }
            }
            if (exists) {
                try {
                    created = false;
                    handle = await agents.resume({ resumeSessionId: sessionId, agentOptions, setup });
                }
                catch (error) {
                    this.opts.log('warn', '预检到日志但 resume 失败，改 create: ' + describe(error));
                    created = true;
                    exists = false;
                    handle = await agents.create({ sessionId, meta, agentOptions, setup });
                }
            }
            else
                try {
                    handle = await agents.create({ sessionId, meta, agentOptions, setup });
                }
                catch (error) {
                    this.opts.log('warn', '创建会话失败（多半是同 id 已有持久化日志），改用 resume: ' + describe(error));
                    created = false;
                    handle = await agents.resume({ resumeSessionId: sessionId, agentOptions, setup });
                }
        }
        // 照 dsh-onebot：create/resume 后必须等 agent 就绪（whenIdle）再投递消息，
        // 否则 followup 落不到正在初始化的 agent 上，表现为"消息进去了但这一轮不跑"
        try {
            await handle.agent.whenIdle();
            if (freshGeneration !== undefined && String(handle.agent.session.id) !== String(sessionId)) throw new Error("CONTEXT_SESSION_MISMATCH");
        }
        catch (error) {
            try {
                await handle.dispose();
            }
            catch {
                // 以 whenIdle 的错误为准
            }
            throw error;
        }
        // QQ 渠道没人能点"同意"：审批策略设为 never（否则每轮 turn 会被 blocked）
        try {
            const approval = this.opts.ctx.approval;
            if (approval?.setPolicy !== undefined) {
                approval.setPolicy(handle.agent, 'never');
                this.opts.log('debug', '审批策略已设为 never（QQ 会话无法交互审批）');
            }
            else {
                this.opts.log('warn', '宿主没有 approval.setPolicy（可能仍会被审批挡住）');
            }
        }
        catch (error) {
            this.opts.log('warn', '设置审批策略失败: ' + describe(error));
        }
        if (this.stopped) { await handle.dispose(); throw new Error('SOCIAL_BRIDGE_STOPPED'); }
        try {
            // A session reopened in the DSH UI can already have a live handle.
            // Apply the same restriction before validating and publishing it.
            if (liveAgent !== undefined && handle.agent.ctx?.tools) this.social.secureAgent(handle.agent.ctx);
            this.social.validateGenerationAgent(handle.agent);
        } catch (error) {
            try { await handle.dispose(); } catch {}
            throw error;
        }
        const state = {
            ref,
            cwd,
            agent: handle.agent,
            dispose: () => handle.dispose(),
            buffer: [],
            lastReplyId: '',
            recentReplyIds: [],
            fresh: created,
            turnStarted: false,
            retried: false,
        };
        if (freshGeneration !== undefined) return state;
        this.publishSocialChat(state);
        await this.attachToWorkspace(cwd, workspaceTitle(ref), handle.agent.session.id);
        this.opts.log('info', '会话就绪: ' + ref.key + ' → ' + String(handle.agent.session.id) + ' (cwd=' + cwd + ')');
        return state;
    }
    publishSocialChat(state) {
        const { ref } = state;
        const id = String(state.agent.session.id);
        this.chats.set(ref.key, state);
        this.bySession.set(id, ref.key);
        // 新会话也要立刻套用群/人设（否则只有"保存设置"时才会补上）
        {
            const persona = this.personas.get(ref.key);
            if (persona !== undefined && persona !== '')
                this.personaBySession.set(id, persona);
            else
                this.personaBySession.delete(id);
        }
        // Session registration is synchronous with the authority commit.
    }
    /**
     * 把会话挂进工作区：宿主要求 **工作区路径必须等于会话 cwd**，所以每个聊天目录本身就是
     * 一个工作区（一群一格 / 一人一格）。照 dsh-onebot：resolveByPath → create(path,title) → attachSession。
     */
    /** 该会话是否已被归档（归档门禁会把每一轮判成 blocked，所以要换新会话）。 */
    isArchived(sessionId) {
        try {
            const registry = this.opts.ctx.workspaceRegistry;
            const ids = registry?.archivedSessionIds ?? [];
            return ids.some(id => String(id) === sessionId);
        }
        catch {
            return false;
        }
    }
    /** 重新解析 personaOverrides（配置热更新时调用）。 */
    refreshPersonas() { this.personas.clear(); this.personaBySession.clear(); }
    /** systemPrompt.context 的取值函数：按 assembly 里的 sessionId 找该会话的人设。 */
    personaText() { return ''; }
    async attachToWorkspace(cwd, title, sessionId) {
        try {
            const registry = this.opts.ctx.workspaceRegistry;
            if (registry === undefined) {
                this.opts.log('warn', '宿主没有 workspaceRegistry 服务（无法挂工作区）');
                return;
            }
            let workspace = await registry.resolveByPath?.(cwd);
            if (workspace === undefined && registry.create !== undefined) {
                workspace = await registry.create(cwd, title);
                this.opts.log('info', '已创建分组（工作区）: ' + title + ' → ' + cwd);
            }
            if (workspace?.attachSession === undefined) {
                this.opts.log('warn', '工作区对象不可挂载: ' + cwd);
                return;
            }
            await workspace.attachSession(String(sessionId));
            this.opts.log('info', '会话已挂到分组: ' + String(workspace.path ?? cwd));
        }
        catch (error) {
            this.opts.log('warn', '挂工作区失败: ' + describe(error));
        }
    }
    /** 会话工作目录：开了 perChatWorkspace 时每个 QQ 会话一个子目录（侧边栏按工作区归拢）。 */
    async cwdFor(ref) {
        if (!validChatRef(ref)) throw new Error('ONEBOT_CHAT_INVALID');
        const base = this.opts.config.workspacePath.trim();
        if (base === '')
            return process.cwd();
        if (!this.opts.config.perChatWorkspace)
            return base;
        const dir = conversationPath(base, ref.key);
        try {
            await mkdir(dir, { recursive: true });
        }
        catch (error) {
            throw new Error('ONEBOT_CHAT_DIRECTORY_FAILED');
        }
        return dir;
    }

    dispatch(chat, text, blocks = [], parts = []) {
        this.debugLog(chat.cwd, 'dispatch 进入 ref=' + chat.ref.key + ' text=' + text.length + '字 blocks=' + blocks.length + ' parts=' + parts.length);
        chat.buffer = [];
        chat.lastText = text;
        // 每次投递前重新断言「免审批」：用户在 GUI 换过权限档位也能继续工作
        try {
            const approval = this.opts.ctx.approval;
            approval?.setPolicy?.(chat.agent, 'never');
        }
        catch {
            // 尽力而为；失败时后续仍会按原策略走
        }
        if (chat.titleSet !== true) {
            chat.titleSet = true;
            try {
                const titles = this.opts.ctx.sessionTitle;
                const named = titles?.rename?.(chat.agent.session, titleFrom(text));
                this.opts.log('debug', '会话标题: ' + String(named?.title ?? titleFrom(text)));
            }
            catch (error) {
                this.opts.log('debug', '设置会话标题失败: ' + describe(error));
            }
        }
        if (parts.length > 0)
            this.debugLog(chat.cwd, '图片消息 blocks=' + blocks.length + ' parts=' + parts.length);
        let pending;
        try {
            this.recallSurface.flush(chat);
            const message = this.sdk.createUserMessage({
                // 图片块放在文本之前（与 dsh-qqbot 一致；text 在前时日志里只剩 text）
                content: [...blocks, { type: 'text', text }],
                source: { kind: 'plugin:dsh-social-onebot' },
            });
            this.recallSurface.remember(chat,this.social?.active?.get(chat.ref.key),message);
            pending = chat.agent.followup(message);
            this.opts.log('info', '已投递到模型: ' + chat.ref.key + ' (' + text.length + ' 字)');
        }
        catch (error) { throw error; }
        // followup 可能是异步的（会话被归档/删除、agent 已释放时会 reject）——必须接住，否则消息静默丢失
        if (pending !== null && typeof pending === 'object' && typeof pending.then === 'function') {
            void pending.catch((error) => {
                this.opts.log('warn', '投递被拒: ' + describe(error));
                void this.recoverChat(chat, error);
            });
        }
        chat.dispatchedAt = Date.now();
    }
    async recoverChat(chat, error, notify = true) {
        if (this.social && this.chats.get(chat.ref.key) !== chat) return;
        if (chat.startTimer !== undefined) {
            clearTimeout(chat.startTimer);
            chat.startTimer = undefined;
        }
        // 换一个会话 id：否则 create 会撞上归档/失效的旧 id，又 resume 回那个死会话
        this.sessionSuffixes.set(chat.ref.key, Date.now().toString(36));
        this.chats.delete(chat.ref.key);
        for (const [sid, key] of [...this.bySession]) {
            if (key === chat.ref.key)
                this.bySession.delete(sid);
        }
        try {
            await chat.dispose();
        }
        catch {
            // agent 可能已被宿主释放，忽略
        }
        // The core records recovery. No raw exception is sent to QQ.
    }
    async probeMute(ref) {
        if (ref.kind !== 'group')
            return undefined;
        const selfId = await this.selfQq();
        if (selfId === '')
            return undefined;
        try {
            const member = await this.opts.conn.call('get_group_member_info', {
                group_id: ref.id,
                user_id: selfId,
                no_cache: true,
            });
            const until = Number(member?.shut_up_timestamp ?? 0);
            if (Number.isFinite(until) && until * 1000 > Date.now())
                return until * 1000;
        }
        catch {
            // 查不到成员信息就继续看全员禁言
        }
        try {
            const info = await this.opts.conn.call('get_group_info', { group_id: ref.id, no_cache: true });
            if (Number(info?.group_all_shut ?? 0) > 0)
                return Date.now() + 15 * 60_000;
        }
        catch {
            // 忽略
        }
        return 0;
    }
    async selfQq() {
        const configured = this.opts.config.botQQ.trim();
        if (configured !== '')
            return configured;
        if (this.selfQqCache !== '')
            return this.selfQqCache;
        try {
            const info = await this.opts.conn.call('get_login_info');
            const id = String(info?.user_id ?? '').trim();
            if (id !== '')
                this.selfQqCache = id;
            return id;
        }
        catch {
            return '';
        }
    }
    async sendText(chat, text) {
        const turn=this.social?.active?.get(chat.ref.key);
        // 群禁言期间直接不发（QQ 会拒，还白烧一轮模型）
        const mutedUntil = this.mutedUntil.get(chat.ref.key) ?? 0;
        if (mutedUntil > Date.now()) {
            this.opts.log('info', '本群禁言中，暂停发送: ' + chat.ref.key + '（解禁 ' + new Date(mutedUntil).toLocaleTimeString('zh-CN') + '）');
            return;
        }
        const plan = await this.planOutbound(chat, text);
        const groups = splitSegments(plan.segments, this.opts.config.splitMaxChars);
        const interval = this.opts.config.sendIntervalMs;
        for (let index = 0; index < groups.length; index += 1) {
            if (this.social?.active?.get(chat.ref.key)!==turn) return;
            const parts = groups[index] ?? [];
            const message = [];
            if (index === 0 && this.opts.config.replyAsQuote && chat.lastReplyId !== '') {
                message.push({ type: 'reply', data: { id: chat.lastReplyId } });
            }
            for (const part of parts) {
                message.push(part.kind === 'text' ? { type: 'text', data: { text: part.text } } : { type: 'face', data: { id: part.id } });
            }
            if (message.length === 0)
                continue;
            const ok = await this.sendSegments(chat, message);
            if (!ok)
                return;
            this.opts.log('info', '已发送到 QQ: ' + chat.ref.key + '（' + parts.length + ' 段）');
            if (interval > 0 && index < groups.length - 1) {
                await new Promise(resolve => setTimeout(resolve, interval));
            }
        }
        // 图片/表情包单独发（每张一条），图自己会说话
        for (const file of plan.images) {
            if (this.social?.active?.get(chat.ref.key)!==turn) return;
            await this.sendImagePath(chat, file);
        }
        // 记录这轮带没带表情（供下轮注入做频率提示）
        this.noteReplyMemeState(chat.ref.key, plan.images.length > 0 || plan.segments.some(part => part.kind === 'face'));
    }
    async sendImagePath(chat, file, allowed) {
        if (this.opts.config.dryRun) {
            this.opts.log('info', '[dryRun] 本应发送图片: ' + chat.ref.key + ' ← ' + file);
            return;
        }
        let url = '';
        let name = '';
        try {
            const packed = await packLocalImage(file, this.opts.config.outboundImageMaxBytes);
            url = packed.url;
            name = packed.name;
        }
        catch (error) {
            this.opts.log('warn', '读取待发送图片失败: ' + describe(error));
            return;
        }
        const message = [{ type: 'image', data: { file: url } }];
        const sent = await this.sendSegments(chat, message, allowed);
        if (sent)
            this.opts.log('info', '已发送图片到 QQ: ' + chat.ref.key + ' (' + name + ')');
    }

    onSessionEvent(session, event) {
        if (this.stopped) return;
        const key = this.bySession.get(String(session.id)), chat = this.chats.get(key);
        if (!chat || !this.social) return;
        this.recallSurface.observe(chat,session,event);
        chat.lastEventAt = Date.now();
        if (event.type === 'turn/start') { chat.turnStarted = true; chat.buffer = []; return; }
        if (event.type === 'assistant/message') { const text = messageText(event.data?.message); if (text.trim()) chat.buffer.push(text.trim()); return; }
        if (event.type === 'turn/end') { void this.social.finishTurn(chat, event); }
    }
    async planOutbound(chat, text) {
        const segments = [], images = []; let last = 0;
        const pattern = /\[表情:\s*([^\]]*)\]/g;
        for (const match of String(text).matchAll(pattern)) {
            if (match.index > last) segments.push({ kind: 'text', text: text.slice(last, match.index) });
            const id = this.opts.config.faceFallback ? faceFor(match[1], this.recentFaceIds) : undefined;
            if (id !== undefined) segments.push({ kind: 'face', id });
            last = match.index + match[0].length;
        }
        if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
        return { segments: trimParts(segments), images };
    }
    noteReplyMemeState(key, hadMeme) { this.repliesSinceMeme.set(key, hadMeme ? 0 : (this.repliesSinceMeme.get(key) ?? 0) + 1); }
    async sendSegments(chat, message, sourceOverride) {
        if (this.stopped || !this.opts.config.enabled || !this.social || !validChatRef(chat.ref)) return false;
        const source=sourceOverride??this.social.active?.get(chat.ref.key)?.source;
        if (source?.direction==='in' && !allowAccess(this.opts.config,chat.ref,String(source.qq))) return false;
        if ((this.mutedUntil.get(chat.ref.key) ?? 0) > Date.now()) return false;
        if (this.opts.config.dryRun) return true;
        chat.socialLastSentMessageId = '';
        try {
            const result = await this.opts.conn.call('send_msg', {
                message_type: chat.ref.kind,
                ...(chat.ref.kind === 'group' ? { group_id: chat.ref.id } : { user_id: chat.ref.id }), message,
            });
            const id = String(result?.message_id ?? '');
            if (!/^-?\d{1,24}$/.test(id)) return false;
            chat.socialLastSentMessageId = id;
            chat.recentReplyIds = [...chat.recentReplyIds, id].slice(-30);
            for (const seg of message) if (seg.type === 'face') this.recentFaceIds = [String(seg.data.id), ...this.recentFaceIds].slice(0, 8);
            return true;
        } catch (error) {
            if (error?.code === 'ONEBOT_ACTION_REJECTED' && chat.ref.kind === 'group') {
                const until = await this.probeMute(chat.ref);
                if (until > Date.now()) this.mutedUntil.set(chat.ref.key, until);
            }
            return false;
        }
    }
}
/** 从助手消息里抽纯文本（工具调用等非文本段忽略）。 */
function messageText(message) {
    const content = message?.content;
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const part of content) {
        const item = part;
        if (item.type === 'text' && typeof item.text === 'string')
            parts.push(item.text);
    }
    return parts.join('');
}
function describe(error) {
    if (error instanceof Error)
        return error.message;
    return String(error);
}
/** 路径归一化：**按当前平台**统一分隔符、去尾斜杠；Windows 额外小写（盘符/路径不区分大小写）。 */
function normalizePath(input) {
    const trimmed = input.trim();
    if (process.platform === 'win32') {
        let value = trimmed.replace(/\//g, '\\');
        while (value.length > 1 && value.endsWith('\\'))
            value = value.slice(0, -1);
        return value.toLowerCase();
    }
    // Linux / macOS：一律正斜杠（否则会生成 \workspace\memory 这种非法路径）
    let value = trimmed.replace(/\\/g, '/');
    while (value.length > 1 && value.endsWith('/'))
        value = value.slice(0, -1);
    return value;
}
/** 工作区/分组标题：群 → 群 <号>；私聊 → 私聊 <QQ>。 */
function workspaceTitle(ref) {
    const id = ref.key.replace(/^[a-z]+[:：]/, '');
    return ref.kind === 'group' ? '群 ' + id : '私聊 ' + id;
}
/** 去掉首尾纯空白文字段（表情段保留）。 */
export function trimParts(parts) {
    const out = [...parts];
    while (out.length > 0) {
        const first = out[0];
        if (first === undefined || first.kind !== 'text')
            break;
        const trimmed = first.text.replace(/^\s+/, '');
        if (trimmed === '') {
            out.shift();
            continue;
        }
        out[0] = { kind: 'text', text: trimmed };
        break;
    }
    while (out.length > 0) {
        const lastPart = out[out.length - 1];
        if (lastPart === undefined || lastPart.kind !== 'text')
            break;
        const trimmed = lastPart.text.replace(/\s+$/, '');
        if (trimmed === '') {
            out.pop();
            continue;
        }
        out[out.length - 1] = { kind: 'text', text: trimmed };
        break;
    }
    return out;
}
/**
 * 把混排片段按字数上限切成多条消息（表情不占字数、跟着当前条走）。
 * maxChars <= 0 表示不分段。
 */
export function splitSegments(parts, maxChars) {
    const groups = [];
    let current = [];
    let length = 0;
    const flush = () => {
        if (current.length > 0) {
            groups.push(current);
            current = [];
            length = 0;
        }
    };
    for (const part of parts) {
        if (part.kind === 'face') {
            current.push(part);
            continue;
        }
        let rest = part.text;
        if (maxChars <= 0) {
            current.push({ kind: 'text', text: rest });
            length += rest.length;
            continue;
        }
        while (rest !== '') {
            const room = Math.max(1, maxChars - length);
            const piece = rest.slice(0, room);
            rest = rest.slice(piece.length);
            current.push({ kind: 'text', text: piece });
            length += piece.length;
            if (length >= maxChars)
                flush();
        }
    }
    flush();
    return groups;
}
