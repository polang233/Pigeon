// 由 core/src/lib/mcp/handler.mts 生成，请勿直接修改。
import { randomUUID } from 'node:crypto';
import { normalizeAgentName } from '../common.mjs';
import { TOOLS, PROMPTS, promptMessages, toolText } from './schema.mjs';
import { inferClientFromName, recordSeen, buildInstructions } from './client.mjs';
import { createResources } from './resources.mjs';
import { createToolCaller } from './tools.mjs';
const PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
export function bindHandler(VERSION, runPigeonCli) {
    // client、place：配置里写的 --client、--place；probe：Pigeon 自己“试一下”时，不记握手；notify：往客户端发通知（进度、资源变了）
    function createMcpHandler({ client: configuredClient = '', place = '', probe = false, startedAt = Date.now(), cliRunner = runPigeonCli, notify = () => { }, watchIntervalMs = 2000 } = {}) {
        let connection = '', identified = '';
        let activeClient = normalizeAgentName(configuredClient) || normalizeAgentName(process.env.PIGEON_FROM_AGENT) || '';
        const who = { agent: activeClient, place: String(place || ''), from: activeClient ? 'config' : '', clientName: '', clientVersion: '' };
        const session = {
            get connection() { return connection; },
            get identified() { return identified; },
            set identified(value) { identified = value; },
            get activeClient() { return activeClient; },
        };
        const resources = createResources(who, session, cliRunner, notify, watchIntervalMs);
        const { subs, startDispatchWatch, stopDispatchWatch, settingsRaw, rulesData, loftsData } = resources;
        const callTool = createToolCaller(who, session, configuredClient, probe, startedAt, cliRunner, notify, resources);
        const handle = async function handle(req, { signal } = {}) {
            if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
                if (req && req.id !== undefined) {
                    return { jsonrpc: '2.0', id: req.id, error: { code: -32600, message: 'Invalid Request' } };
                }
                return null;
            }
            const id = req.id;
            const isNotification = id === undefined || id === null;
            const reply = result => (isNotification ? null : { jsonrpc: '2.0', id, result });
            const fail = (code, message) => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message } });
            switch (req.method) {
                case 'initialize': {
                    const params = req.params && typeof req.params === 'object' ? req.params : {};
                    connection = probe || isNotification ? '' : randomUUID();
                    identified = '';
                    who.clientName = String(params.clientInfo?.name || '').slice(0, 80);
                    who.clientVersion = String(params.clientInfo?.version || '').slice(0, 40);
                    if (!activeClient) {
                        activeClient = inferClientFromName(who.clientName);
                        if (activeClient)
                            Object.assign(who, { agent: activeClient, from: 'handshake' });
                    }
                    const requested = String(params.protocolVersion || '');
                    const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : '2025-03-26';
                    if (!probe)
                        recordSeen(who.agent || '_unknown', { at: Date.now(), clientName: who.clientName, clientVersion: who.clientVersion, place: who.place, from: who.from, protocol: protocolVersion });
                    return reply({
                        protocolVersion,
                        capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} },
                        serverInfo: { name: 'pigeon', version: VERSION },
                        instructions: buildInstructions(who, await settingsRaw()),
                    });
                }
                case 'notifications/initialized':
                case 'notifications/cancelled':
                    return null;
                case 'prompts/list':
                    return reply({ prompts: PROMPTS });
                case 'prompts/get': {
                    const name = String(req.params?.name || '');
                    const msgs = promptMessages(name, req.params?.arguments || {});
                    if (!msgs)
                        return fail(-32602, `Unknown prompt: ${name}`);
                    return reply({ description: PROMPTS.find(x => x.name === name)?.description || '', messages: msgs });
                }
                case 'resources/subscribe':
                case 'resources/unsubscribe': {
                    const uri = String(req.params?.uri || '');
                    if (req.method === 'resources/subscribe')
                        subs.add(uri);
                    else
                        subs.delete(uri);
                    // 分派规则变了（网页改规则、指挥换了，或者数据目录搬走了）就告诉客户端重读 pigeon://rules；
                    // 每次轮询都重新解析 pigeonDir()（含 .pigeon-moved 跳转），搬完后自动改盯新目录的 dispatch.json
                    if (subs.has('pigeon://rules'))
                        startDispatchWatch();
                    else
                        stopDispatchWatch();
                    return reply({});
                }
                case 'ping':
                    return reply({});
                case 'tools/list':
                    return reply({ tools: TOOLS });
                case 'tools/call': {
                    const params = req.params && typeof req.params === 'object' ? req.params : {};
                    if (isNotification && ['pigeon_whoami', 'pigeon_verify', 'pigeon_wait'].includes(params.name))
                        return null;
                    if (!params.name)
                        return fail(-32602, 'Missing tool name');
                    try {
                        return reply(await callTool(String(params.name), params.arguments || {}, signal, params._meta));
                    }
                    catch (e) {
                        return reply(toolText({ ok: false, error: e?.message || String(e) }, true));
                    }
                }
                case 'resources/list':
                    return reply({
                        resources: [
                            { uri: 'pigeon://rules', name: 'Pigeon 协作分派规则', mimeType: 'application/json' },
                            { uri: 'pigeon://lofts', name: 'Pigeon 设备与对话列表', mimeType: 'application/json' },
                        ],
                    });
                case 'resources/read': {
                    const uri = req.params?.uri;
                    if (uri === 'pigeon://rules') {
                        return reply({
                            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await rulesData(''), null, 2) }],
                        });
                    }
                    if (uri === 'pigeon://lofts') {
                        return reply({
                            contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await loftsData({ refresh: false, limit: 20, signal }), null, 2) }],
                        });
                    }
                    return fail(-32602, `Unknown resource: ${uri || ''}`);
                }
                default:
                    return fail(-32601, `Method not found: ${req.method}`);
            }
        };
        handle.stop = () => { stopDispatchWatch(); };
        handle.who = who;
        return handle;
    }
    return createMcpHandler;
}
