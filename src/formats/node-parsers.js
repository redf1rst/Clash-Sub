import { parse as parseYaml } from 'yaml';
import { parseProxyUrl } from '../parsers/proxy-url.js';
import { formatServerAddress } from '../utils/address.js';
import {
	PROXY_URI_LINE_REGEX,
	decodeBase64Utf8,
	detectSoftwareFormat,
	normalizeFormatName,
	parseIniSections,
	splitCsvRespectQuotes,
	tryParseJsonLoose,
	unquote
} from './detect.js';

const MAX_IMPORT_BYTES = 3 * 1024 * 1024;
const MAX_IMPORT_PROXIES = 2000;

function utf8ByteLength(text) {
	return new TextEncoder().encode(String(text || '')).byteLength;
}

function toBool(value) {
	if (typeof value === 'boolean') return value;
	const s = String(value ?? '').trim().toLowerCase();
	if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
	if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
	return undefined;
}

function toPort(value) {
	const num = Number(value);
	return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : null;
}

function parseHostPort(addr) {
	const raw = String(addr || '').trim();
	if (!raw) return null;
	// [ipv6]:port
	const v6 = raw.match(/^\[([^\]]+)\]:(\d+)$/);
	if (v6) {
		const port = toPort(v6[2]);
		return port ? { server: formatServerAddress(v6[1]), port } : null;
	}
	const lastColon = raw.lastIndexOf(':');
	if (lastColon <= 0) return null;
	const host = raw.slice(0, lastColon).trim();
	const port = toPort(raw.slice(lastColon + 1).trim());
	if (!host || !port) return null;
	return { server: formatServerAddress(host), port };
}

function hasNonEmptyString(value) {
	return typeof value === 'string' ? value.trim().length > 0 : value !== undefined && value !== null && String(value).trim().length > 0;
}

/**
 * 校验节点的基础字段与协议必填凭据（仅检查协议真正必需的凭据，可选字段不拦截）
 * 返回缺失项列表；为空数组表示通过。
 */
export function validateProxyRequiredFields(proxy) {
	if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy)) {
		return ['无效节点对象'];
	}
	const missing = [];
	const type = String(proxy.type || '').trim().toLowerCase();
	if (!type) missing.push('type');
	if (!hasNonEmptyString(proxy.server)) missing.push('server');
	if (!toPort(proxy.port)) missing.push('port');

	switch (type) {
		case 'ss':
			if (!hasNonEmptyString(proxy.cipher)) missing.push('cipher');
			if (!hasNonEmptyString(proxy.password)) missing.push('password');
			break;
		case 'ssr':
			if (!hasNonEmptyString(proxy.cipher)) missing.push('cipher');
			if (!hasNonEmptyString(proxy.password)) missing.push('password');
			if (!hasNonEmptyString(proxy.protocol)) missing.push('protocol');
			if (!hasNonEmptyString(proxy.obfs)) missing.push('obfs');
			break;
		case 'vmess':
		case 'vless':
			if (!hasNonEmptyString(proxy.uuid)) missing.push('uuid');
			break;
		case 'trojan':
		case 'hysteria2':
		case 'anytls':
			if (!hasNonEmptyString(proxy.password)) missing.push('password');
			break;
		case 'hysteria':
			if (!hasNonEmptyString(proxy['auth-str']) && !hasNonEmptyString(proxy.auth)) {
				missing.push('auth-str');
			}
			break;
		case 'tuic':
			// TUIC v4 使用 token，TUIC v5 使用 uuid + password
			if (!hasNonEmptyString(proxy.token)) {
				if (!hasNonEmptyString(proxy.uuid)) missing.push('uuid');
				if (!hasNonEmptyString(proxy.password)) missing.push('password');
			}
			break;
		case 'snell':
			if (!hasNonEmptyString(proxy.psk)) missing.push('psk');
			break;
		case 'wireguard':
			if (!hasNonEmptyString(proxy['private-key'])) missing.push('private-key');
			if (!hasNonEmptyString(proxy['public-key'])) missing.push('public-key');
			break;
		case 'ssh':
			if (!hasNonEmptyString(proxy.username)) missing.push('username');
			if (!hasNonEmptyString(proxy.password) && !hasNonEmptyString(proxy.privateKey) && !hasNonEmptyString(proxy['private-key'])) {
				missing.push('password 或 private-key');
			}
			break;
		case 'mieru':
			if (!hasNonEmptyString(proxy.username)) missing.push('username');
			if (!hasNonEmptyString(proxy.password)) missing.push('password');
			break;
		case 'http':
		case 'https':
		case 'socks5':
			// HTTP / SOCKS5 代理认证为可选，不强制 username/password
			break;
		default:
			break;
	}
	return missing;
}

function cleanProxy(proxy, diagnostics = null, label = '') {
	if (!proxy || typeof proxy !== 'object' || Array.isArray(proxy)) return null;
	let type = String(proxy.type || '').trim().toLowerCase();
	if (type === 'shadowsocks') type = 'ss';
	else if (type === 'shadowsocksr') type = 'ssr';
	else if (type === 'socks') type = 'socks5';
	else if (type === 'hy2') type = 'hysteria2';
	else if (type === 'tuic-v5') type = 'tuic';
	else if (type === 'wg') type = 'wireguard';

	const server = proxy.server ? formatServerAddress(String(proxy.server).trim()) : '';
	const port = toPort(proxy.port);

	const out = { ...proxy, type, server, port };
	if (typeof out.name === 'string') {
		out.name = out.name.trim();
	} else if (out.name != null) {
		out.name = String(out.name).trim();
	}

	const missing = validateProxyRequiredFields(out);
	if (missing.length > 0) {
		if (Array.isArray(diagnostics)) {
			const targetLabel = out.name || label || (server ? `${server}${port ? ':' + port : ''}` : type || '未命名节点');
			diagnostics.push(`节点 "${targetLabel}"${type ? ` (${type})` : ''} 缺少必填项: ${missing.join(', ')}`);
		}
		return null;
	}
	return out;
}

function compactObject(obj) {
	const result = {};
	for (const [k, v] of Object.entries(obj)) {
		if (v === undefined || v === null || v === '') continue;
		if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue;
		if (Array.isArray(v) && v.length === 0) continue;
		result[k] = v;
	}
	return result;
}

function parseKeyValueTokens(tokens) {
	const positional = [];
	const params = {};
	for (const rawToken of tokens) {
		const token = rawToken.trim();
		if (!token) continue;
		const eqIdx = token.indexOf('=');
		if (eqIdx > 0 && /^[a-zA-Z0-9_.-]+$/.test(token.slice(0, eqIdx).trim())) {
			const key = token.slice(0, eqIdx).trim().toLowerCase();
			const val = unquote(token.slice(eqIdx + 1).trim());
			params[key] = val;
		} else {
			positional.push(unquote(token));
		}
	}
	return { positional, params };
}

function parseWsHeadersString(value) {
	const headers = {};
	if (!value) return headers;
	// Surge 格式：ws-headers=Host:example.com|User-Agent:foo
	for (const item of String(value).split('|')) {
		const idx = item.indexOf(':');
		if (idx > 0) {
			const k = item.slice(0, idx).trim();
			const v = item.slice(idx + 1).trim();
			if (k && v) headers[k] = v;
		}
	}
	return headers;
}

/* ----------------------------- 1. Mihomo / Stash ----------------------------- */

function dedentYamlSnippet(raw) {
	const rawLines = String(raw || '').split(/\r?\n/).filter(l => l.trim() !== '');
	if (!rawLines.length) return '';
	const nonComment = rawLines.filter(l => !l.trim().startsWith('#'));
	const minIndent = Math.min(...nonComment.map(l => (l.match(/^[ \t]*/)?.[0].length || 0)));
	if (minIndent > 0) {
		return rawLines.map(l => l.slice(minIndent)).join('\n');
	}
	if (rawLines.length > 1 && rawLines[0].startsWith('- ')) {
		const restMin = Math.min(...nonComment.slice(1).map(l => (l.match(/^[ \t]*/)?.[0].length || 0)));
		if (restMin > 2) {
			const shift = restMin - 2;
			return rawLines.map((l, idx) => (idx === 0 ? l : l.slice(Math.min(shift, l.match(/^[ \t]*/)?.[0].length || 0)))).join('\n');
		}
	}
	return rawLines.join('\n');
}

function parseYamlProxies(raw) {
	const proxies = [];
	const diagnostics = [];
	let parsed;
	try {
		parsed = parseYaml(dedentYamlSnippet(raw), { maxAliasCount: 50, uniqueKeys: false });
	} catch (error) {
		return { proxies: [], diagnostics: [`YAML 解析失败: ${error.message}`] };
	}

	let list = null;
	if (Array.isArray(parsed)) {
		list = parsed;
	} else if (parsed && typeof parsed === 'object') {
		if (Array.isArray(parsed.proxies)) list = parsed.proxies;
		else if (parsed.type && (parsed.server || parsed.port || parsed.name)) list = [parsed];
	}

	if (!list) return { proxies: [], diagnostics };

	for (const item of list) {
		if (typeof item === 'string') {
			const uri = item.trim();
			if (PROXY_URI_LINE_REGEX.test(uri)) {
				const beforeDiagCount = diagnostics.length;
				const p = parseUriLine(uri, diagnostics);
				if (p) proxies.push(p);
				else if (diagnostics.length === beforeDiagCount) diagnostics.push(`代理链接解析失败: ${uri.slice(0, 60)}`);
			}
			continue;
		}
		const beforeDiagCount = diagnostics.length;
		const normalized = cleanProxy(item, diagnostics);
		if (normalized) proxies.push(normalized);
		else if (diagnostics.length === beforeDiagCount) diagnostics.push('跳过了无效的 YAML 节点条目');
	}
	return { proxies, diagnostics };
}

/* -------------------------------- 2. sing-box -------------------------------- */

function applySingBoxTls(target, tls) {
	if (!tls || typeof tls !== 'object' || tls.enabled === false) return;
	target.tls = true;
	if (tls.server_name) {
		if (target.type === 'trojan' || target.type === 'hysteria' || target.type === 'hysteria2' || target.type === 'tuic' || target.type === 'anytls') {
			target.sni = tls.server_name;
		} else {
			target.servername = tls.server_name;
		}
	}
	if (tls.insecure === true) target['skip-cert-verify'] = true;
	if (Array.isArray(tls.alpn) && tls.alpn.length) target.alpn = tls.alpn.map(String);
	if (tls.utls?.enabled && tls.utls.fingerprint) {
		target['client-fingerprint'] = String(tls.utls.fingerprint);
	}
	if (tls.reality?.enabled && tls.reality.public_key) {
		target['reality-opts'] = compactObject({
			'public-key': tls.reality.public_key,
			'short-id': tls.reality.short_id
		});
	}
}

function applySingBoxTransport(target, transport) {
	if (!transport || typeof transport !== 'object') return;
	const t = String(transport.type || '').toLowerCase();
	if (t === 'ws') {
		target.network = 'ws';
		target['ws-opts'] = compactObject({
			path: transport.path || '/',
			headers: transport.headers,
			'max-early-data': transport.max_early_data,
			'early-data-header-name': transport.early_data_header_name
		});
	} else if (t === 'grpc') {
		target.network = 'grpc';
		target['grpc-opts'] = compactObject({
			'grpc-service-name': transport.service_name || ''
		});
	} else if (t === 'http') {
		target.network = 'h2';
		target['h2-opts'] = compactObject({
			path: transport.path,
			host: Array.isArray(transport.host) ? transport.host : (transport.host ? [transport.host] : undefined)
		});
	} else if (t === 'httpupgrade') {
		target.network = 'ws';
		target['ws-opts'] = compactObject({
			path: transport.path || '/',
			headers: transport.host ? { Host: transport.host } : transport.headers,
			'v2ray-http-upgrade': true
		});
	}
}

function parseSingBoxPluginOpts(plugin, pluginOpts) {
	if (!plugin) return {};
	let optsObj = {};
	if (typeof pluginOpts === 'string') {
		for (const seg of pluginOpts.split(';')) {
			const idx = seg.indexOf('=');
			if (idx > 0) optsObj[seg.slice(0, idx).trim()] = seg.slice(idx + 1).trim();
			else if (seg.trim()) optsObj[seg.trim()] = true;
		}
	} else if (pluginOpts && typeof pluginOpts === 'object') {
		optsObj = { ...pluginOpts };
	}

	const lower = String(plugin).toLowerCase();
	if (lower === 'obfs-local' || lower === 'obfs') {
		return {
			plugin: 'obfs',
			'plugin-opts': compactObject({
				mode: optsObj.obfs || optsObj.mode || 'http',
				host: optsObj['obfs-host'] || optsObj.host
			})
		};
	}
	if (lower === 'v2ray-plugin') {
		return {
			plugin: 'v2ray-plugin',
			'plugin-opts': compactObject({
				mode: optsObj.mode || 'websocket',
				host: optsObj.host,
				path: optsObj.path,
				tls: toBool(optsObj.tls)
			})
		};
	}
	return { plugin, 'plugin-opts': Object.keys(optsObj).length ? optsObj : undefined };
}

function convertSingBoxOutbound(outbound, diagnostics = null) {
	if (!outbound || typeof outbound !== 'object') return null;
	const type = String(outbound.type || '').toLowerCase();
	const skipTypes = new Set(['direct', 'block', 'dns', 'selector', 'urltest', 'bridge', 'tor']);
	if (!type || skipTypes.has(type)) return null;

	const name = String(outbound.tag || outbound.name || '').trim();
	const server = outbound.server ? formatServerAddress(String(outbound.server).trim()) : '';
	const port = toPort(outbound.server_port ?? outbound.port);

	// WireGuard 在 sing-box 1.11+ 支持 peers 数组
	if (type === 'wireguard') {
		const peer = Array.isArray(outbound.peers) && outbound.peers[0] ? outbound.peers[0] : outbound;
		const wgServer = peer.server ? formatServerAddress(String(peer.server).trim()) : server;
		const wgPort = toPort(peer.server_port ?? peer.port ?? port);
		const addrs = Array.isArray(outbound.local_address) ? outbound.local_address : (Array.isArray(outbound.address) ? outbound.address : []);
		const ipv4 = addrs.find(a => !String(a).includes(':'));
		const ipv6 = addrs.find(a => String(a).includes(':'));
		return cleanProxy(compactObject({
			name: name || (wgServer && wgPort ? `${wgServer}:${wgPort}` : ''),
			type: 'wireguard',
			server: wgServer,
			port: wgPort,
			ip: ipv4,
			ipv6,
			'private-key': outbound.private_key,
			'public-key': peer.peer_public_key || peer.public_key || outbound.peer_public_key,
			'pre-shared-key': peer.pre_shared_key || outbound.pre_shared_key,
			reserved: peer.reserved || outbound.reserved,
			mtu: outbound.mtu,
			udp: true
		}), diagnostics, name);
	}

	const base = { name: name || (server && port ? `${server}:${port}` : ''), server, port };

	switch (type) {
		case 'shadowsocks':
		case 'ss': {
			const pluginFields = parseSingBoxPluginOpts(outbound.plugin, outbound.plugin_opts);
			return cleanProxy(compactObject({
				...base,
				type: 'ss',
				cipher: outbound.method || outbound.cipher,
				password: outbound.password,
				udp: outbound.network !== 'tcp',
				'udp-over-tcp': outbound.udp_over_tcp === true || Boolean(outbound.udp_over_tcp?.enabled) || undefined,
				...pluginFields
			}), diagnostics, name);
		}
		case 'shadowsocksr':
		case 'ssr':
			return cleanProxy(compactObject({
				...base,
				type: 'ssr',
				cipher: outbound.method || outbound.cipher,
				password: outbound.password,
				protocol: outbound.protocol,
				'protocol-param': outbound.protocol_param,
				obfs: outbound.obfs,
				'obfs-param': outbound.obfs_param,
				udp: true
			}), diagnostics, name);
		case 'vmess': {
			const node = compactObject({
				...base,
				type: 'vmess',
				uuid: outbound.uuid,
				alterId: Number(outbound.alter_id ?? outbound.alterId ?? 0) || 0,
				cipher: outbound.security || outbound.cipher || 'auto',
				udp: outbound.network !== 'tcp'
			});
			applySingBoxTls(node, outbound.tls);
			applySingBoxTransport(node, outbound.transport);
			return cleanProxy(node, diagnostics, name);
		}
		case 'vless': {
			const node = compactObject({
				...base,
				type: 'vless',
				uuid: outbound.uuid,
				flow: outbound.flow,
				udp: outbound.network !== 'tcp'
			});
			applySingBoxTls(node, outbound.tls);
			applySingBoxTransport(node, outbound.transport);
			return cleanProxy(node, diagnostics, name);
		}
		case 'trojan': {
			const node = compactObject({
				...base,
				type: 'trojan',
				password: outbound.password,
				udp: outbound.network !== 'tcp'
			});
			applySingBoxTls(node, outbound.tls);
			applySingBoxTransport(node, outbound.transport);
			return cleanProxy(node, diagnostics, name);
		}
		case 'hysteria2': {
			const node = compactObject({
				...base,
				type: 'hysteria2',
				password: outbound.password,
				up: outbound.up_mbps ? `${outbound.up_mbps} Mbps` : outbound.up,
				down: outbound.down_mbps ? `${outbound.down_mbps} Mbps` : outbound.down,
				obfs: outbound.obfs?.type,
				'obfs-password': outbound.obfs?.password,
				ports: Array.isArray(outbound.server_ports) ? outbound.server_ports.join(',') : outbound.server_ports,
				'hop-interval': outbound.hop_interval ? parseInt(outbound.hop_interval, 10) || undefined : undefined,
				udp: true
			});
			applySingBoxTls(node, outbound.tls);
			return cleanProxy(node, diagnostics, name);
		}
		case 'hysteria': {
			const node = compactObject({
				...base,
				type: 'hysteria',
				'auth-str': outbound.auth_str || outbound.auth,
				up: outbound.up || (outbound.up_mbps ? `${outbound.up_mbps} Mbps` : undefined),
				down: outbound.down || (outbound.down_mbps ? `${outbound.down_mbps} Mbps` : undefined),
				obfs: outbound.obfs,
				udp: true
			});
			applySingBoxTls(node, outbound.tls);
			return cleanProxy(node, diagnostics, name);
		}
		case 'tuic': {
			const node = compactObject({
				...base,
				type: 'tuic',
				uuid: outbound.uuid,
				password: outbound.password,
				'congestion-controller': outbound.congestion_control || 'bbr',
				'udp-relay-mode': outbound.udp_relay_mode || 'native',
				'reduce-rtt': outbound.zero_rtt_handshake || undefined
			});
			applySingBoxTls(node, outbound.tls);
			return cleanProxy(node, diagnostics, name);
		}
		case 'socks':
		case 'socks5':
			return cleanProxy(compactObject({
				...base,
				type: 'socks5',
				username: outbound.username,
				password: outbound.password,
				udp: outbound.network !== 'tcp'
			}), diagnostics, name);
		case 'http':
		case 'https': {
			const node = compactObject({
				...base,
				type: 'http',
				username: outbound.username,
				password: outbound.password
			});
			applySingBoxTls(node, outbound.tls);
			return cleanProxy(node, diagnostics, name);
		}
		case 'anytls': {
			const node = compactObject({
				...base,
				type: 'anytls',
				password: outbound.password
			});
			applySingBoxTls(node, outbound.tls);
			return cleanProxy(node, diagnostics, name);
		}
		case 'ssh':
			return cleanProxy(compactObject({
				...base,
				type: 'ssh',
				username: outbound.user || outbound.username,
				password: outbound.password,
				privateKey: outbound.private_key
			}), diagnostics, name);
		case 'snell':
			return cleanProxy(compactObject({
				...base,
				type: 'snell',
				psk: outbound.psk,
				version: outbound.version || 4
			}), diagnostics, name);
		default:
			return null;
	}
}

function parseSingBoxProxies(raw) {
	const diagnostics = [];
	const parsed = tryParseJsonLoose(raw);
	if (!parsed) return { proxies: [], diagnostics: ['JSON 解析失败'] };

	let outbounds = [];
	if (Array.isArray(parsed)) {
		outbounds = parsed;
	} else if (Array.isArray(parsed.outbounds)) {
		outbounds = parsed.outbounds;
	} else if (parsed.type && (parsed.server || parsed.peers || parsed.tag)) {
		outbounds = [parsed];
	}

	const proxies = [];
	for (const outbound of outbounds) {
		const converted = convertSingBoxOutbound(outbound, diagnostics);
		if (converted) proxies.push(converted);
	}
	return { proxies, diagnostics };
}

/* ----------------------------- 3. Quantumult X ------------------------------ */

function parseQxServerLine(line, diagnostics = null) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return null;
	const keyword = line.slice(0, eqIdx).trim().toLowerCase();
	const rest = line.slice(eqIdx + 1).trim();
	const tokens = splitCsvRespectQuotes(rest);
	if (tokens.length === 0) return null;

	const { params } = parseKeyValueTokens(tokens.slice(1));
	const addr = parseHostPort(tokens[0]);
	if (!addr) {
		if (Array.isArray(diagnostics)) {
			const rawAddr = String(tokens[0] || '').trim();
			const missing = [];
			if (!rawAddr || rawAddr.startsWith(':')) missing.push('server');
			missing.push('port');
			const targetLabel = params.tag || rawAddr || keyword;
			diagnostics.push(`节点 "${targetLabel}" (${keyword}) 缺少必填项: ${missing.join(', ')}`);
		}
		return null;
	}
	const name = params.tag || `${addr.server}:${addr.port}`;
	const udp = toBool(params['udp-relay']);
	const tlsVerify = toBool(params['tls-verification']);
	const skipCertVerify = tlsVerify === false ? true : (tlsVerify === true ? false : undefined);
	const realityPubKey = params['reality-base64-pubkey'];
	const realityShortId = params['reality-hex-shortid'];

	const applyQxObfsTransport = (node, defaultTls = false) => {
		const obfs = (params.obfs || '').toLowerCase();
		const overTls = toBool(params['over-tls']);
		const hasTls = defaultTls || overTls === true || obfs === 'over-tls' || obfs === 'wss' || Boolean(realityPubKey);
		if (hasTls) node.tls = true;
		const sni = params['tls-host'] || params['obfs-host'];
		if (sni && hasTls) {
			if (node.type === 'trojan' || node.type === 'anytls') node.sni = sni;
			else node.servername = sni;
		}
		if (obfs === 'ws' || obfs === 'wss') {
			node.network = 'ws';
			node['ws-opts'] = compactObject({
				path: params['obfs-uri'] || '/',
				headers: params['obfs-host'] ? { Host: params['obfs-host'] } : undefined
			});
		} else if (obfs === 'http') {
			node.network = 'http';
			node['http-opts'] = compactObject({
				path: [params['obfs-uri'] || '/'],
				headers: params['obfs-host'] ? { Host: [params['obfs-host']] } : undefined
			});
		}
		if (skipCertVerify !== undefined) node['skip-cert-verify'] = skipCertVerify;
		if (params['tls-cert-sha256']) node.fingerprint = params['tls-cert-sha256'];
		if (realityPubKey) {
			node['reality-opts'] = compactObject({
				'public-key': realityPubKey,
				'short-id': realityShortId
			});
		}
	};

	switch (keyword) {
		case 'shadowsocks': {
			// QX 用 shadowsocks 关键字同时表达 SS 与 SSR（含 ssr-protocol 时为 SSR）
			if (params['ssr-protocol']) {
				return cleanProxy(compactObject({
					name,
					type: 'ssr',
					server: addr.server,
					port: addr.port,
					cipher: params.method,
					password: params.password,
					protocol: params['ssr-protocol'],
					'protocol-param': params['ssr-protocol-param'],
					obfs: params.obfs || 'plain',
					'obfs-param': params['obfs-host'],
					udp: udp ?? true
				}), diagnostics, name);
			}
			const node = compactObject({
				name,
				type: 'ss',
				server: addr.server,
				port: addr.port,
				cipher: params.method,
				password: params.password,
				udp: udp ?? true
			});
			const obfs = (params.obfs || '').toLowerCase();
			if (obfs === 'http' || obfs === 'tls') {
				node.plugin = 'obfs';
				node['plugin-opts'] = compactObject({
					mode: obfs,
					host: params['obfs-host']
				});
			} else if (obfs === 'ws' || obfs === 'wss') {
				node.plugin = 'v2ray-plugin';
				node['plugin-opts'] = compactObject({
					mode: 'websocket',
					tls: obfs === 'wss',
					host: params['obfs-host'],
					path: params['obfs-uri'] || '/',
					'skip-cert-verify': skipCertVerify
				});
			}
			if (params['udp-over-tcp'] && params['udp-over-tcp'] !== 'false') {
				node['udp-over-tcp'] = true;
				if (params['udp-over-tcp'] === 'sp.v1') node['udp-over-tcp-version'] = 1;
				else if (params['udp-over-tcp'] === 'sp.v2') node['udp-over-tcp-version'] = 2;
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'vmess': {
			const node = compactObject({
				name,
				type: 'vmess',
				server: addr.server,
				port: addr.port,
				uuid: params.password || params.uuid,
				cipher: params.method || 'auto',
				alterId: toBool(params.aead) === false ? 1 : 0,
				udp: udp ?? true
			});
			applyQxObfsTransport(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'vless': {
			const node = compactObject({
				name,
				type: 'vless',
				server: addr.server,
				port: addr.port,
				uuid: params.password || params.uuid,
				udp: udp ?? true
			});
			applyQxObfsTransport(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'trojan': {
			const node = compactObject({
				name,
				type: 'trojan',
				server: addr.server,
				port: addr.port,
				password: params.password,
				udp: udp ?? true
			});
			applyQxObfsTransport(node, true);
			return cleanProxy(node, diagnostics, name);
		}
		case 'http': {
			const node = compactObject({
				name,
				type: 'http',
				server: addr.server,
				port: addr.port,
				username: params.username,
				password: params.password
			});
			applyQxObfsTransport(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'socks5': {
			const node = compactObject({
				name,
				type: 'socks5',
				server: addr.server,
				port: addr.port,
				username: params.username,
				password: params.password,
				udp: udp ?? false
			});
			applyQxObfsTransport(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'anytls': {
			const node = compactObject({
				name,
				type: 'anytls',
				server: addr.server,
				port: addr.port,
				password: params.password,
				sni: params['tls-host'],
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? true
			});
			return cleanProxy(node, diagnostics, name);
		}
		default:
			return null;
	}
}

function extractIniProxyLines(raw, sections, primarySectionKey) {
	if (sections.has(primarySectionKey)) {
		return sections.get(primarySectionKey);
	}
	const hasAnyNamedSection = Array.from(sections.keys()).some(k => k !== '');
	if (hasAnyNamedSection) {
		return [];
	}
	return String(raw || '').split(/\r?\n/).map(l => l.trim());
}

function parseQxProxies(raw) {
	const sections = parseIniSections(raw);
	const lines = extractIniProxyLines(raw, sections, 'server_local');
	const proxies = [];
	const diagnostics = [];

	for (const line of lines) {
		if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
		if (PROXY_URI_LINE_REGEX.test(line)) {
			const beforeDiag = diagnostics.length;
			const uriProxy = parseUriLine(line, diagnostics);
			if (uriProxy) proxies.push(uriProxy);
			else if (diagnostics.length === beforeDiag) diagnostics.push(`代理链接解析失败: ${line.slice(0, 60)}`);
			continue;
		}
		const beforeDiag = diagnostics.length;
		const node = parseQxServerLine(line, diagnostics);
		if (node) proxies.push(node);
		else if (diagnostics.length === beforeDiag) diagnostics.push(`无法解析 QX 节点行: ${line.slice(0, 60)}`);
	}
	return { proxies, diagnostics };
}

/* ---------------------------------- 4. Loon --------------------------------- */

function parseLoonProxyLine(line, diagnostics = null) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return null;
	const name = line.slice(0, eqIdx).trim();
	const rhs = line.slice(eqIdx + 1).trim();
	const tokens = splitCsvRespectQuotes(rhs);
	if (tokens.length === 0) return null;

	const proto = tokens[0].trim().toLowerCase();
	const server = tokens[1] ? formatServerAddress(unquote(tokens[1])) : '';
	const port = tokens[2] ? toPort(unquote(tokens[2])) : null;
	if (!server || !port) {
		if (Array.isArray(diagnostics)) {
			const missing = [];
			if (!server) missing.push('server');
			if (!port) missing.push('port');
			diagnostics.push(`节点 "${name || '未命名节点'}"${proto ? ` (${proto})` : ''} 缺少必填项: ${missing.join(', ')}`);
		}
		return null;
	}

	const { positional, params } = parseKeyValueTokens(tokens.slice(3));
	const udp = toBool(params.udp);
	const skipCertVerify = toBool(params['skip-cert-verify']);
	const overTls = toBool(params['over-tls']);
	const alpn = params.alpn ? params.alpn.split(',').map(s => s.trim()).filter(Boolean) : undefined;

	const applyLoonTransportAndTls = (node, defaultTls = false) => {
		const transport = (params.transport || 'tcp').toLowerCase();
		if (defaultTls || overTls === true || params['public-key']) node.tls = true;
		if (params.sni) {
			if (node.type === 'trojan' || node.type === 'hysteria2' || node.type === 'tuic' || node.type === 'anytls') {
				node.sni = params.sni;
			} else {
				node.servername = params.sni;
			}
		}
		if (skipCertVerify !== undefined) node['skip-cert-verify'] = skipCertVerify;
		if (alpn?.length) node.alpn = alpn;
		if (params['tls-profile']) node['client-fingerprint'] = params['tls-profile'];
		if (params['tls-cert-sha256']) node.fingerprint = params['tls-cert-sha256'];
		if (params['public-key']) {
			node['reality-opts'] = compactObject({
				'public-key': params['public-key'],
				'short-id': params['short-id']
			});
		}
		if (transport === 'ws') {
			node.network = 'ws';
			node['ws-opts'] = compactObject({
				path: params.path || '/',
				headers: params.host ? { Host: params.host } : undefined
			});
		} else if (transport === 'grpc') {
			node.network = 'grpc';
			node['grpc-opts'] = compactObject({
				'grpc-service-name': params.path || params['service-name'] || ''
			});
		} else if (transport === 'http') {
			node.network = 'http';
			node['http-opts'] = compactObject({
				path: [params.path || '/'],
				headers: params.host ? { Host: [params.host] } : undefined
			});
		}
	};

	switch (proto) {
		case 'shadowsocks':
		case 'ss': {
			const cipher = positional[0] || params['encrypt-method'] || params.method;
			const password = positional[1] ?? params.password;
			const node = compactObject({
				name,
				type: 'ss',
				server,
				port,
				cipher,
				password,
				udp: udp ?? true,
				'udp-over-tcp': toBool(params['udp-over-tcp'])
			});
			const obfsName = (params['obfs-name'] || params.obfs || '').toLowerCase();
			if (obfsName === 'http' || obfsName === 'tls') {
				node.plugin = 'obfs';
				node['plugin-opts'] = compactObject({
					mode: obfsName,
					host: params['obfs-host']
				});
			} else if (params['shadow-tls-password']) {
				node.plugin = 'shadow-tls';
				node['plugin-opts'] = compactObject({
					password: params['shadow-tls-password'],
					host: params['shadow-tls-sni'],
					version: params['shadow-tls-version'] ? Number(params['shadow-tls-version']) : 3
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'shadowsocksr':
		case 'ssr': {
			const cipher = positional[0] || params.method;
			const password = positional[1] ?? params.password;
			return cleanProxy(compactObject({
				name,
				type: 'ssr',
				server,
				port,
				cipher,
				password,
				protocol: params.protocol || 'origin',
				'protocol-param': params['protocol-param'],
				obfs: params.obfs || 'plain',
				'obfs-param': params['obfs-param'],
				udp: udp ?? true
			}), diagnostics, name);
		}
		case 'vmess': {
			const cipher = positional.length >= 2 ? positional[0] : (params['encrypt-method'] || params.method || 'auto');
			const uuid = positional.length >= 2 ? positional[1] : (positional[0] || params.uuid || params.username);
			const node = compactObject({
				name,
				type: 'vmess',
				server,
				port,
				uuid,
				cipher,
				alterId: params.alterid !== undefined ? Number(params.alterid) || 0 : 0,
				udp: udp ?? true
			});
			applyLoonTransportAndTls(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'vless': {
			const uuid = positional[0] || params.uuid || params.password;
			const node = compactObject({
				name,
				type: 'vless',
				server,
				port,
				uuid,
				flow: params.flow,
				udp: udp ?? true
			});
			applyLoonTransportAndTls(node, false);
			return cleanProxy(node, diagnostics, name);
		}
		case 'trojan': {
			const password = positional[0] ?? params.password;
			const node = compactObject({
				name,
				type: 'trojan',
				server,
				port,
				password,
				udp: udp ?? true
			});
			applyLoonTransportAndTls(node, true);
			return cleanProxy(node, diagnostics, name);
		}
		case 'hysteria2':
		case 'hy2': {
			const password = positional[0] ?? params.password;
			const node = compactObject({
				name,
				type: 'hysteria2',
				server,
				port,
				password,
				sni: params.sni,
				'skip-cert-verify': skipCertVerify,
				alpn,
				obfs: params['salamander-password'] ? 'salamander' : params.obfs,
				'obfs-password': params['salamander-password'] || params['obfs-password'],
				ports: params['server-ports'] ? params['server-ports'].replace(/:/g, '-') : undefined,
				'hop-interval': params['hop-interval'] ? Number(params['hop-interval']) || undefined : undefined,
				down: params['download-bandwidth'] ? `${params['download-bandwidth']} Mbps` : undefined,
				udp: udp ?? true
			});
			return cleanProxy(node, diagnostics, name);
		}
		case 'snell': {
			const psk = positional[0] ?? params.psk;
			const node = compactObject({
				name,
				type: 'snell',
				server,
				port,
				psk,
				version: params.version ? Number(params.version) || 4 : 4,
				udp
			});
			if (params.obfs && params.obfs !== 'none') {
				node['obfs-opts'] = compactObject({
					mode: params.obfs,
					host: params['obfs-host']
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'tuic':
		case 'tuic-v5': {
			const uuid = positional.length >= 2 ? positional[0] : params.uuid;
			const password = positional.length >= 2 ? positional[1] : (params.password ?? positional[0]);
			return cleanProxy(compactObject({
				name,
				type: 'tuic',
				server,
				port,
				uuid,
				password,
				token: !uuid ? params.token : undefined,
				sni: params.sni,
				alpn: alpn || ['h3'],
				'skip-cert-verify': skipCertVerify,
				'congestion-controller': params['congestion-controller'] || 'bbr',
				'udp-relay-mode': params['udp-relay-mode'] || 'native'
			}), diagnostics, name);
		}
		case 'anytls': {
			const password = positional[0] ?? params.password;
			return cleanProxy(compactObject({
				name,
				type: 'anytls',
				server,
				port,
				password,
				sni: params.sni,
				alpn,
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? true
			}), diagnostics, name);
		}
		case 'http':
		case 'https': {
			const username = positional[0] ?? params.username;
			const password = positional[1] ?? params.password;
			const node = compactObject({
				name,
				type: 'http',
				server,
				port,
				username,
				password,
				tls: proto === 'https' || overTls === true || undefined,
				sni: params.sni,
				'skip-cert-verify': skipCertVerify
			});
			return cleanProxy(node, diagnostics, name);
		}
		case 'socks5':
		case 'socks5-tls': {
			const username = positional[0] ?? params.username;
			const password = positional[1] ?? params.password;
			return cleanProxy(compactObject({
				name,
				type: 'socks5',
				server,
				port,
				username,
				password,
				tls: proto === 'socks5-tls' || overTls === true || undefined,
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? true
			}), diagnostics, name);
		}
		case 'wireguard': {
			return cleanProxy(compactObject({
				name,
				type: 'wireguard',
				server,
				port,
				ip: params['interface-ip'] || params.ip,
				ipv6: params['interface-ipv6'] || params.ipv6,
				'private-key': params['private-key'],
				'public-key': params['public-key'],
				'pre-shared-key': params['preshared-key'] || params['pre-shared-key'],
				reserved: params.reserved ? params.reserved.split(',').map(Number).filter(Number.isFinite) : undefined,
				mtu: params.mtu ? Number(params.mtu) || undefined : undefined,
				udp: true
			}), diagnostics, name);
		}
		default:
			return null;
	}
}

function parseLoonProxies(raw) {
	const sections = parseIniSections(raw);
	const lines = extractIniProxyLines(raw, sections, 'proxy');
	const proxies = [];
	const diagnostics = [];

	for (const line of lines) {
		if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
		if (PROXY_URI_LINE_REGEX.test(line)) {
			const beforeDiag = diagnostics.length;
			const uriProxy = parseUriLine(line, diagnostics);
			if (uriProxy) proxies.push(uriProxy);
			else if (diagnostics.length === beforeDiag) diagnostics.push(`代理链接解析失败: ${line.slice(0, 60)}`);
			continue;
		}
		const beforeDiag = diagnostics.length;
		const node = parseLoonProxyLine(line, diagnostics);
		if (node) proxies.push(node);
		else if (diagnostics.length === beforeDiag) diagnostics.push(`无法解析 Loon 节点行: ${line.slice(0, 60)}`);
	}
	return { proxies, diagnostics };
}

/* ------------------------- 5. Surge & Shadowrocket .conf --------------------- */

function parseSurgeWireGuardSection(sections, sectionName) {
	const key = `wireguard ${String(sectionName || '').trim().toLowerCase()}`;
	const lines = sections.get(key) || [];
	if (lines.length === 0) return null;
	const data = {};
	for (const line of lines) {
		if (!line || line.startsWith('#') || line.startsWith(';')) continue;
		const eqIdx = line.indexOf('=');
		if (eqIdx <= 0) continue;
		const k = line.slice(0, eqIdx).trim().toLowerCase();
		const v = line.slice(eqIdx + 1).trim();
		data[k] = v;
	}
	const peerMatch = data.peer ? data.peer.match(/^\((.*)\)$/) : null;
	const peerContent = peerMatch ? peerMatch[1] : (data.peer || '');
	const { params: peerParams } = parseKeyValueTokens(splitCsvRespectQuotes(peerContent));
	const endpoint = parseHostPort(peerParams.endpoint);
	return compactObject({
		server: endpoint?.server,
		port: endpoint?.port,
		ip: data['self-ip'],
		ipv6: data['self-ip-v6'],
		'private-key': data['private-key'],
		'public-key': peerParams['public-key'],
		'pre-shared-key': peerParams['preshared-key'],
		reserved: peerParams['client-id'] ? peerParams['client-id'].split('/').map(Number).filter(Number.isFinite) : undefined,
		mtu: data.mtu ? Number(data.mtu) || undefined : undefined,
		dns: data['dns-server'] ? data['dns-server'].split(',').map(s => s.trim()).filter(Boolean) : undefined
	});
}

function parseSurgeOrRocketProxyLine(line, sections, diagnostics = null) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return null;
	const name = line.slice(0, eqIdx).trim();
	const rhs = line.slice(eqIdx + 1).trim();
	const tokens = splitCsvRespectQuotes(rhs);
	if (tokens.length < 2) return null;

	const proto = tokens[0].trim().toLowerCase();
	if (proto === 'direct' || proto === 'reject' || proto === 'reject-tinygif' || proto === 'reject-drop') {
		return null;
	}

	// Surge WireGuard 独立段落引用：WG = wireguard, section-name=MyWG
	if (proto === 'wireguard') {
		const { params } = parseKeyValueTokens(tokens.slice(1));
		if (params['section-name']) {
			const wg = parseSurgeWireGuardSection(sections, params['section-name']);
			if (wg) return cleanProxy({ name, type: 'wireguard', ...wg, udp: true }, diagnostics, name);
			if (Array.isArray(diagnostics)) {
				diagnostics.push(`节点 "${name}" (wireguard) 未找到有效的 [WireGuard ${params['section-name']}] 段落`);
			}
			return null;
		}
		// Shadowrocket 内联 wireguard：WG-01 = wireguard, 1.2.3.4, 51820, privateKey=..., publicKey=..., ip=...
		const server = formatServerAddress(unquote(tokens[1]));
		const port = toPort(unquote(tokens[2]));
		if (server && port) {
			const { params: inlineParams } = parseKeyValueTokens(tokens.slice(3));
			return cleanProxy(compactObject({
				name,
				type: 'wireguard',
				server,
				port,
				ip: inlineParams.ip || inlineParams['self-ip'],
				ipv6: inlineParams.ipv6,
				'private-key': inlineParams.privatekey || inlineParams['private-key'],
				'public-key': inlineParams.publickey || inlineParams['public-key'],
				'pre-shared-key': inlineParams.presharedkey || inlineParams['pre-shared-key'],
				mtu: inlineParams.mtu ? Number(inlineParams.mtu) || undefined : undefined,
				udp: true
			}), diagnostics, name);
		}
		return null;
	}

	if (tokens.length < 3) {
		if (Array.isArray(diagnostics)) {
			const missing = [];
			if (!tokens[1] || !unquote(tokens[1]).trim()) missing.push('server');
			if (!tokens[2] || !toPort(unquote(tokens[2]))) missing.push('port');
			diagnostics.push(`节点 "${name || '未命名节点'}"${proto ? ` (${proto})` : ''} 缺少必填项: ${missing.join(', ')}`);
		}
		return null;
	}
	const server = formatServerAddress(unquote(tokens[1]));
	const port = toPort(unquote(tokens[2]));
	if (!server || !port) {
		if (Array.isArray(diagnostics)) {
			const missing = [];
			if (!server) missing.push('server');
			if (!port) missing.push('port');
			diagnostics.push(`节点 "${name || '未命名节点'}"${proto ? ` (${proto})` : ''} 缺少必填项: ${missing.join(', ')}`);
		}
		return null;
	}

	const { positional, params } = parseKeyValueTokens(tokens.slice(3));
	const udp = toBool(params['udp-relay'] ?? params.udp);
	const skipCertVerify = toBool(params['skip-cert-verify'] ?? params.allowinsecure);
	const sni = params.sni || params.peer || params['tls-host'];
	const alpn = params.alpn ? params.alpn.split(',').map(s => s.trim()).filter(Boolean) : undefined;

	switch (proto) {
		case 'ss':
		case 'shadowsocks': {
			const node = compactObject({
				name,
				type: 'ss',
				server,
				port,
				cipher: params['encrypt-method'] || params.method || positional[0],
				password: params.password ?? positional[1],
				udp: udp ?? false
			});
			const obfs = (params.obfs || '').toLowerCase();
			if (obfs === 'http' || obfs === 'tls') {
				node.plugin = 'obfs';
				node['plugin-opts'] = compactObject({
					mode: obfs,
					host: params['obfs-host'] || params.obfsparam
				});
			} else if (params.plugin === 'v2ray-plugin' || obfs === 'websocket' || obfs === 'ws') {
				node.plugin = 'v2ray-plugin';
				node['plugin-opts'] = compactObject({
					mode: 'websocket',
					host: params['obfs-host'] || params.obfsparam,
					path: params['obfs-uri'] || params.path || '/',
					tls: toBool(params.tls)
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'ssr':
		case 'shadowsocksr':
			return cleanProxy(compactObject({
				name,
				type: 'ssr',
				server,
				port,
				cipher: params['encrypt-method'] || params.method,
				password: params.password,
				protocol: params.protocol || 'origin',
				'protocol-param': params['protocol-param'] || params.protoparam,
				obfs: params.obfs || 'plain',
				'obfs-param': params['obfs-param'] || params.obfsparam,
				udp: udp ?? true
			}), diagnostics, name);
		case 'vmess': {
			const node = compactObject({
				name,
				type: 'vmess',
				server,
				port,
				uuid: params.username || params.uuid || params.password,
				cipher: params['encrypt-method'] || params.method || 'auto',
				alterId: toBool(params['vmess-aead']) === false ? 1 : (Number(params.alterid) || 0),
				tls: toBool(params.tls),
				servername: sni,
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? true
			});
			if (toBool(params.ws) || params.obfs === 'websocket' || params.network === 'ws') {
				const headers = parseWsHeadersString(params['ws-headers']);
				if (params.obfsparam && !headers.Host) headers.Host = params.obfsparam;
				node.network = 'ws';
				node['ws-opts'] = compactObject({
					path: params['ws-path'] || params.path || '/',
					headers: Object.keys(headers).length ? headers : undefined
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'vless': {
			const node = compactObject({
				name,
				type: 'vless',
				server,
				port,
				uuid: params.username || params.uuid || params.password,
				flow: params.flow || params.xtls,
				tls: toBool(params.tls) ?? Boolean(sni || params['public-key'] || params.pbk),
				servername: sni,
				'skip-cert-verify': skipCertVerify,
				'client-fingerprint': params['client-fingerprint'] || params.fp,
				udp: udp ?? true
			});
			if (params['public-key'] || params.pbk) {
				node['reality-opts'] = compactObject({
					'public-key': params['public-key'] || params.pbk,
					'short-id': params['short-id'] || params.sid
				});
			}
			if (toBool(params.ws) || params.obfs === 'websocket' || params.network === 'ws') {
				const headers = parseWsHeadersString(params['ws-headers']);
				if (params.obfsparam && !headers.Host) headers.Host = params.obfsparam;
				node.network = 'ws';
				node['ws-opts'] = compactObject({
					path: params['ws-path'] || params.path || '/',
					headers: Object.keys(headers).length ? headers : undefined
				});
			} else if (params.network === 'grpc' || params.obfs === 'grpc') {
				node.network = 'grpc';
				node['grpc-opts'] = compactObject({
					'grpc-service-name': params.path || params['grpc-service-name'] || ''
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'trojan': {
			const node = compactObject({
				name,
				type: 'trojan',
				server,
				port,
				password: params.password,
				sni,
				'skip-cert-verify': skipCertVerify,
				alpn,
				udp: udp ?? true
			});
			if (toBool(params.ws) || params.obfs === 'websocket') {
				const headers = parseWsHeadersString(params['ws-headers']);
				if (params.obfsparam && !headers.Host) headers.Host = params.obfsparam;
				node.network = 'ws';
				node['ws-opts'] = compactObject({
					path: params['ws-path'] || params.path || '/',
					headers: Object.keys(headers).length ? headers : undefined
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'snell': {
			const node = compactObject({
				name,
				type: 'snell',
				server,
				port,
				psk: params.psk,
				version: params.version ? Number(params.version) || 4 : 4,
				udp
			});
			if (params.obfs && params.obfs !== 'none') {
				node['obfs-opts'] = compactObject({
					mode: params.obfs,
					host: params['obfs-host']
				});
			}
			return cleanProxy(node, diagnostics, name);
		}
		case 'tuic':
		case 'tuic-v5':
			return cleanProxy(compactObject({
				name,
				type: 'tuic',
				server,
				port,
				token: params.token,
				uuid: params.uuid,
				password: params.password,
				sni,
				alpn: alpn || ['h3'],
				'skip-cert-verify': skipCertVerify,
				'congestion-controller': params['congestion-controller'] || 'bbr',
				'udp-relay-mode': params['udp-relay-mode'] || 'native'
			}), diagnostics, name);
		case 'hysteria2':
		case 'hy2':
			return cleanProxy(compactObject({
				name,
				type: 'hysteria2',
				server,
				port,
				password: params.password || params.auth,
				sni,
				'skip-cert-verify': skipCertVerify,
				alpn,
				obfs: params.obfs || (params['obfs-password'] ? 'salamander' : undefined),
				'obfs-password': params['obfs-password'],
				ports: params['port-hopping'] ? params['port-hopping'].replace(/;/g, ',') : params.mport,
				'hop-interval': params['port-hopping-interval'] ? Number(params['port-hopping-interval']) || undefined : undefined,
				down: params['download-bandwidth'] ? `${params['download-bandwidth']} Mbps` : undefined,
				udp: udp ?? true
			}), diagnostics, name);
		case 'anytls':
			return cleanProxy(compactObject({
				name,
				type: 'anytls',
				server,
				port,
				password: params.password,
				sni,
				alpn,
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? true
			}), diagnostics, name);
		case 'http':
		case 'https':
			return cleanProxy(compactObject({
				name,
				type: 'http',
				server,
				port,
				username: params.username ?? positional[0],
				password: params.password ?? positional[1],
				tls: proto === 'https' || toBool(params.tls) || undefined,
				sni,
				'skip-cert-verify': skipCertVerify
			}), diagnostics, name);
		case 'socks5':
		case 'socks5-tls':
			return cleanProxy(compactObject({
				name,
				type: 'socks5',
				server,
				port,
				username: params.username ?? positional[0],
				password: params.password ?? positional[1],
				tls: proto === 'socks5-tls' || toBool(params.tls) || undefined,
				'skip-cert-verify': skipCertVerify,
				udp: udp ?? false
			}), diagnostics, name);
		default:
			return null;
	}
}

function parseSurgeOrRocketProxies(raw) {
	const sections = parseIniSections(raw);
	const lines = extractIniProxyLines(raw, sections, 'proxy');
	const proxies = [];
	const diagnostics = [];

	for (const line of lines) {
		if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
		if (PROXY_URI_LINE_REGEX.test(line)) {
			const beforeDiag = diagnostics.length;
			const uriProxy = parseUriLine(line, diagnostics);
			if (uriProxy) proxies.push(uriProxy);
			else if (diagnostics.length === beforeDiag) diagnostics.push(`代理链接解析失败: ${line.slice(0, 60)}`);
			continue;
		}
		const beforeDiag = diagnostics.length;
		const node = parseSurgeOrRocketProxyLine(line, sections, diagnostics);
		if (node) proxies.push(node);
		else if (diagnostics.length === beforeDiag) {
			const eqIdx = line.indexOf('=');
			const rhs = eqIdx > 0 ? line.slice(eqIdx + 1).trim().toLowerCase() : '';
			if (!/^(direct|reject|reject-tinygif|reject-drop)\b/.test(rhs)) {
				diagnostics.push(`无法解析 Surge/Shadowrocket 节点行: ${line.slice(0, 60)}`);
			}
		}
	}
	return { proxies, diagnostics };
}

/* ---------------------------- 6. Shadowrocket URI ---------------------------- */

// 兼容 Shadowrocket 扩展格式的 vmess://base64(cipher:uuid@host:port)?remarks=...&obfs=...
function parseShadowrocketVmessUri(uri, diagnostics = null) {
	if (!/^vmess:\/\//i.test(uri)) return null;
	const withoutScheme = uri.slice(8);
	const qIdx = withoutScheme.indexOf('?');
	if (qIdx < 0) return null;
	const b64Part = withoutScheme.slice(0, qIdx);
	const queryStr = withoutScheme.slice(qIdx + 1).split('#')[0];
	const decoded = decodeBase64Utf8(b64Part);
	if (!decoded || !decoded.includes('@')) return null;

	const match = decoded.match(/^([^:]+):([^@]+)@(.+):(\d+)$/);
	if (!match) return null;
	const [, cipher, uuid, host, portStr] = match;
	const port = toPort(portStr);
	if (!port) return null;

	const params = new URLSearchParams(queryStr);
	const name = params.get('remarks') || `${host}:${port}`;
	const obfs = (params.get('obfs') || '').toLowerCase();
	const tls = params.get('tls') === '1' || params.get('tls') === 'true';
	const node = compactObject({
		name,
		type: 'vmess',
		server: formatServerAddress(host),
		port,
		uuid,
		cipher: cipher || 'auto',
		alterId: Number(params.get('alterId') || 0) || 0,
		tls: tls || undefined,
		servername: params.get('peer') || params.get('sni') || undefined,
		'skip-cert-verify': params.get('allowInsecure') === '1' ? true : undefined,
		udp: true
	});
	if (obfs === 'websocket' || obfs === 'ws') {
		node.network = 'ws';
		node['ws-opts'] = compactObject({
			path: params.get('path') || '/',
			headers: params.get('obfsParam') ? { Host: params.get('obfsParam') } : undefined
		});
	}
	return cleanProxy(node, diagnostics, name);
}

function parseUriLine(line, diagnostics = null) {
	const trimmed = String(line || '').trim();
	if (!PROXY_URI_LINE_REGEX.test(trimmed)) return null;
	const normalized = trimmed.replace(/^([a-z][a-z0-9+.-]*):\/\//i, (_, scheme) => `${scheme.toLowerCase()}://`);
	const parsed = parseProxyUrl(normalized);
	if (parsed) {
		const cleaned = cleanProxy(parsed, diagnostics, trimmed.slice(0, 48));
		if (cleaned) {
			// 提取 URI #tag 作为原始名称（若 parseProxyUrl 没有填充）
			const hashIdx = trimmed.indexOf('#');
			if (hashIdx > 0 && !cleaned.name) {
				try {
					cleaned.name = decodeURIComponent(trimmed.slice(hashIdx + 1).trim());
				} catch {
					cleaned.name = trimmed.slice(hashIdx + 1).trim();
				}
			}
			return cleaned;
		}
		return null;
	}
	const rocketVmess = parseShadowrocketVmessUri(normalized, diagnostics);
	if (rocketVmess) return rocketVmess;
	if (Array.isArray(diagnostics)) {
		const scheme = (normalized.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1] || '').toLowerCase();
		const hashIdx = trimmed.indexOf('#');
		let label = '';
		if (hashIdx > 0) {
			try {
				label = decodeURIComponent(trimmed.slice(hashIdx + 1).trim());
			} catch {
				label = trimmed.slice(hashIdx + 1).trim();
			}
		}
		diagnostics.push(`节点 "${label || trimmed.slice(0, 48)}"${scheme ? ` (${scheme})` : ''} 链接格式无效或缺少必填项`);
	}
	return null;
}

function parseUriList(raw) {
	const proxies = [];
	const diagnostics = [];
	for (const line of String(raw || '').split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith(';')) continue;
		if (!PROXY_URI_LINE_REGEX.test(trimmed)) continue;
		const beforeDiag = diagnostics.length;
		const node = parseUriLine(trimmed, diagnostics);
		if (node) proxies.push(node);
		else if (diagnostics.length === beforeDiag) diagnostics.push(`代理链接解析失败: ${trimmed.slice(0, 48)}`);
	}
	return { proxies, diagnostics };
}

/**
 * 从任意 7 种软件格式的文件内容中提取并规范化节点列表。
 * 支持：mihomo / sing-box / stash / loon / qx / shadowrocket / surge（含 Base64 编码）。
 */
export function parseNodesFromContent(content, options = {}) {
	if (typeof content !== 'string' || !content.trim()) {
		return { detectedFormat: 'unknown', proxies: [], skippedCount: 0, diagnostics: ['导入内容为空'] };
	}
	if (utf8ByteLength(content) > MAX_IMPORT_BYTES) {
		throw new Error(`导入文件超过 ${Math.floor(MAX_IMPORT_BYTES / (1024 * 1024))} MiB 大小限制`);
	}

	const filename = String(options.filename || '');
	const formatHint = normalizeFormatName(options.formatHint);

	// 准备原文（保留首行缩进以便 YAML 片段还原）与最多两层 Base64 解码候选
	const rawFull = content.replace(/^\uFEFF/, '');
	const raw = rawFull.trim();
	const candidates = [rawFull];
	let last = raw;
	for (let depth = 0; depth < 2; depth++) {
		if (last.includes('\n') && !/^[A-Za-z0-9+/=_\-\s]+$/.test(last)) break;
		const decoded = decodeBase64Utf8(last);
		if (!decoded || decoded === last || utf8ByteLength(decoded) > MAX_IMPORT_BYTES) break;
		candidates.push(decoded);
		last = decoded;
	}

	let bestResult = { detectedFormat: formatHint || 'unknown', proxies: [], diagnostics: [] };

	for (const candidate of candidates) {
		const detectedFormat = formatHint || detectSoftwareFormat(candidate, { filename });
		let parsed;

		switch (detectedFormat) {
			case 'mihomo':
			case 'stash':
				parsed = parseYamlProxies(candidate);
				break;
			case 'singbox':
				parsed = parseSingBoxProxies(candidate);
				break;
			case 'qx':
				parsed = parseQxProxies(candidate);
				break;
			case 'loon':
				parsed = parseLoonProxies(candidate);
				break;
			case 'surge':
				parsed = parseSurgeOrRocketProxies(candidate);
				break;
			case 'shadowrocket': {
				// Shadowrocket 可能是 URI 列表，也可能是 .conf 文件
				const sections = parseIniSections(candidate);
				if (sections.has('proxy') || (candidate.includes('=') && candidate.includes(',') && !PROXY_URI_LINE_REGEX.test(candidate.split(/\r?\n/)[0].trim()))) {
					parsed = parseSurgeOrRocketProxies(candidate);
				} else {
					parsed = parseUriList(candidate);
				}
				break;
			}
			default: {
				// 兜底依次尝试 URI、sing-box、YAML
				const uriTry = parseUriList(candidate);
				if (uriTry.proxies.length > 0) {
					parsed = uriTry;
				} else {
					const jsonTry = parseSingBoxProxies(candidate);
					if (jsonTry.proxies.length > 0) {
						parsed = jsonTry;
					} else {
						parsed = parseYamlProxies(candidate);
					}
				}
				break;
			}
		}

		if (parsed.proxies.length > bestResult.proxies.length) {
			bestResult = {
				detectedFormat: detectedFormat !== 'unknown' ? detectedFormat : bestResult.detectedFormat,
				proxies: parsed.proxies,
				diagnostics: parsed.diagnostics
			};
		} else if (bestResult.proxies.length === 0 && detectedFormat !== 'unknown') {
			bestResult.detectedFormat = detectedFormat;
			if (parsed.diagnostics.length) bestResult.diagnostics = parsed.diagnostics;
		}
	}

	if (bestResult.proxies.length > MAX_IMPORT_PROXIES) {
		throw new Error(`单次导入超过 ${MAX_IMPORT_PROXIES} 个节点限制`);
	}

	return {
		detectedFormat: bestResult.detectedFormat,
		proxies: bestResult.proxies,
		skippedCount: bestResult.diagnostics.length,
		diagnostics: bestResult.diagnostics
	};
}

export { MAX_IMPORT_BYTES, MAX_IMPORT_PROXIES };
