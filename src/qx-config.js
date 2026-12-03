// Quantumult X 配置转写。
// 语法依据 QX 官方示例配置（QuantmultX 实例配置文件.txt）与 curtinp118 的 QX_Config.conf，
// 将 mihomo 配置的全局选项、DNS、策略组、节点与规则映射为 QX 的各配置段落。

const QX_LIST_BASE = 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/QuantumultX';
const QX_ADS_LIST = 'https://raw.githubusercontent.com/TG-Twilight/AWAvenue-Ads-Rule/main/Filters/AWAvenue-Ads-Rule-QuantumultX.list';
const QX_CHECK_URL = 'http://www.gstatic.com/generate_204';
const QX_NETWORK_CHECK_URL = 'http://www.apple.com/library/test/success.html';
const QX_DEFAULT_UPDATE_INTERVAL = 86400;

// mihomo 的 MRS 规则集在 QX 中没有原生等价物，按语义降级为公开维护的 QX 格式远程列表；
// null 表示在 [filter_local] 内联展开，未列出的规则集直接跳过。
const QX_RULE_SETS = {
	google_domain: [{ list: 'Google' }],
	google_ip: [{ list: 'Google' }],
	advertising_ads: [{ url: QX_ADS_LIST, tag: 'AWAvenue Ads' }],
	'Advertising-ads': [{ url: QX_ADS_LIST, tag: 'AWAvenue Ads' }],
	ai: [{ list: 'OpenAI' }, { list: 'Claude' }, { list: 'Gemini' }],
	netflix_domain: [{ list: 'Netflix' }],
	netflix_ip: [{ list: 'Netflix' }],
	tiktok_domain: [{ list: 'TikTok' }],
	spotify_domain: [{ list: 'Spotify' }],
	paypal_domain: [{ list: 'PayPal' }],
	microsoft_domain: [{ list: 'Microsoft' }],
	oracle_domain: [{ list: 'Oracle' }],
	apple_cn_domain: [{ list: 'Apple' }],
	gfw_domain: [{ list: 'Global' }],
	'geolocation-!cn': [{ list: 'Global' }],
	cn_domain: [{ list: 'ChinaMax' }],
	cn_ip: [{ list: 'ChinaIPs' }],
	telegram_ip: [{ list: 'Telegram' }],
	private_domain: null,
	private_ip: null,
	fakeip_filter: null,
	stun_domain: null
};

const QX_PRIVATE_IPV4 = [
	'10.0.0.0/8',
	'100.64.0.0/10',
	'127.0.0.0/8',
	'169.254.0.0/16',
	'172.16.0.0/12',
	'192.168.0.0/16',
	'224.0.0.0/4'
];
const QX_PRIVATE_IPV6 = ['fc00::/7', 'fe80::/10'];
const QX_EXCLUDED_ROUTES = [...QX_PRIVATE_IPV4, '239.255.255.250/32'];
const QX_DEFAULT_DNS_EXCLUSION = ['*.cmpassport.com', '*.jegotrip.com.cn', '*.icitymobile.mobi', 'id6.me'];
const QX_RESERVED_POLICIES = new Set(['direct', 'reject', 'proxy']);

const VMESS_METHODS = {
	none: 'none',
	zero: 'none',
	auto: 'none',
	aes128gcm: 'aes-128-gcm',
	'aes-128-gcm': 'aes-128-gcm',
	'chacha20-poly1305': 'chacha20-poly1305',
	'chacha20-ietf-poly1305': 'chacha20-poly1305'
};

// 机场常在订阅里塞入「剩余流量」「套餐到期」等非代理信息节点。
const JUNK_PROXY_PATTERN = /(剩余流量|套餐到期|到期时间|距离下次|流量重置|重置时间|套餐流量|官网地址|官方网址)/;

function qxText(value, fallback = '') {
	const text = String(value ?? '')
		.replace(/[\r\n\t]+/g, ' ')
		.replace(/,/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return text || fallback;
}

function qxSafeParam(value) {
	return String(value ?? '')
		.replace(/[\r\n,]+/g, '')
		.trim();
}

function qxAddress(server, port) {
	const host = String(server ?? '').replace(/^\[|\]$/g, '').trim();
	const numericPort = Number(port);
	if (!host || !Number.isInteger(numericPort) || numericPort <= 0 || numericPort > 65535) return '';
	return `${host.includes(':') ? `[${host}]` : host}:${numericPort}`;
}

function firstHeader(headers, ...names) {
	if (!headers || typeof headers !== 'object') return '';
	for (const name of names) {
		const value = headers[name];
		if (Array.isArray(value) && value.length) return String(value[0]);
		if (typeof value === 'string' && value) return value;
	}
	return '';
}

function qxCertPin(proxy) {
	const fingerprint = String(proxy.fingerprint || '').trim();
	return /^[0-9a-f]{64}$/i.test(fingerprint) ? fingerprint.toLowerCase() : '';
}

function qxUdpRelay(proxy) {
	return `udp-relay=${proxy.udp === false ? 'false' : 'true'}`;
}

// 将 Clash 节点传输层映射到 QX 参数；不支持 gRPC / h2 / xhttp 等传输方式时返回 null。
function qxTransport(proxy) {
	const network = String(proxy.network || 'tcp').toLowerCase();
	const server = String(proxy.server || '');
	const servername = String(proxy.servername || proxy.sni || '');
	const tls = proxy.tls === true;

	if (network === 'ws') {
		const wsOpts = proxy['ws-opts'] || {};
		const host = firstHeader(wsOpts.headers, 'Host', 'host') || servername || server;
		return {
			obfs: tls ? 'wss' : 'ws',
			obfsHost: host,
			obfsUri: String(wsOpts.path || '/'),
			tls
		};
	}
	if (network === 'http') {
		const httpOpts = proxy['http-opts'] || {};
		const host = firstHeader(httpOpts.headers, 'Host', 'host') || servername || server;
		const path = Array.isArray(httpOpts.path) ? httpOpts.path[0] : httpOpts.path;
		return {
			obfs: 'http',
			obfsHost: host,
			obfsUri: String(path || '/'),
			tls
		};
	}
	if (network === 'tcp') {
		return {
			obfs: tls ? 'over-tls' : '',
			obfsHost: tls ? (servername || server) : '',
			obfsUri: '',
			tls
		};
	}
	return null;
}

// VMess / VLESS 在 QX 中使用 obfs=over-tls / obfs=ws / obfs=wss / obfs=http 表达传输层与 TLS。
function appendV2RayTransport(parts, transport, proxy) {
	if (transport.obfs) {
		parts.push(`obfs=${transport.obfs}`);
		if (transport.obfsHost) parts.push(`obfs-host=${qxSafeParam(transport.obfsHost)}`);
		if (transport.obfsUri && (transport.obfs === 'ws' || transport.obfs === 'wss' || transport.obfs === 'http')) {
			parts.push(`obfs-uri=${qxSafeParam(transport.obfsUri)}`);
		}
	}
	if (transport.tls) {
		if (proxy['skip-cert-verify'] === true) {
			parts.push('tls-verification=false');
		} else {
			parts.push('tls-verification=true');
			const pin = qxCertPin(proxy);
			if (pin) parts.push(`tls-cert-sha256=${pin}`);
		}
	}
}

function qxShadowsocks(proxy, address, tag) {
	const method = qxSafeParam(proxy.cipher || 'aes-128-gcm');
	const password = qxSafeParam(proxy.password ?? '');
	const parts = [`shadowsocks=${address}`, `method=${method}`, `password=${password}`];
	const plugin = String(proxy.plugin || '').toLowerCase();
	const opts = proxy['plugin-opts'] || {};

	let hasTls = false;
	if (plugin === 'obfs' || plugin === 'obfs-local') {
		const mode = String(opts.mode || 'http').toLowerCase() === 'tls' ? 'tls' : 'http';
		parts.push(`obfs=${mode}`);
		if (opts.host) parts.push(`obfs-host=${qxSafeParam(opts.host)}`);
		if (mode === 'http' && opts.path) parts.push(`obfs-uri=${qxSafeParam(opts.path)}`);
	} else if (plugin === 'v2ray-plugin') {
		hasTls = opts.tls === true;
		parts.push(`obfs=${hasTls ? 'wss' : 'ws'}`);
		if (opts.host) parts.push(`obfs-host=${qxSafeParam(opts.host)}`);
		if (opts.path) parts.push(`obfs-uri=${qxSafeParam(opts.path)}`);
	} else if (plugin) {
		// shadow-tls / gost-plugin / restls / kcptun 在 QX 没有对应实现
		return null;
	}

	if (hasTls) {
		if (opts['skip-cert-verify'] === true || proxy['skip-cert-verify'] === true) {
			parts.push('tls-verification=false');
		} else {
			parts.push('tls-verification=true');
			const pin = qxCertPin(opts.fingerprint ? opts : proxy);
			if (pin) parts.push(`tls-cert-sha256=${pin}`);
		}
	}

	const uotVersion = Number(proxy['udp-over-tcp-version']);
	if (uotVersion === 1) parts.push('udp-over-tcp=sp.v1');
	else if (uotVersion === 2) parts.push('udp-over-tcp=sp.v2');
	else if (proxy['udp-over-tcp'] === true) parts.push('udp-over-tcp=true');

	parts.push('fast-open=false', qxUdpRelay(proxy), `tag=${tag}`);
	return parts.join(', ');
}

// QX 沿用 shadowsocks 关键字表达 SSR，参数名为 ssr-protocol / ssr-protocol-param / obfs / obfs-host。
function qxShadowsocksR(proxy, address, tag) {
	const method = qxSafeParam(proxy.cipher || 'aes-128-cfb');
	const password = qxSafeParam(proxy.password ?? '');
	const parts = [`shadowsocks=${address}`, `method=${method}`, `password=${password}`];
	const protocol = qxSafeParam(proxy.protocol || '');
	if (protocol && protocol !== 'origin') {
		parts.push(`ssr-protocol=${protocol}`);
		if (proxy['protocol-param']) parts.push(`ssr-protocol-param=${qxSafeParam(proxy['protocol-param'])}`);
	}
	const obfs = qxSafeParam(proxy.obfs || '');
	if (obfs && obfs !== 'plain') {
		parts.push(`obfs=${obfs}`);
		if (proxy['obfs-param']) parts.push(`obfs-host=${qxSafeParam(proxy['obfs-param'])}`);
	}
	parts.push('fast-open=false', qxUdpRelay(proxy), `tag=${tag}`);
	return parts.join(', ');
}

function qxVmess(proxy, address, tag) {
	if (proxy['reality-opts']) return null;
	const transport = qxTransport(proxy);
	if (!transport) return null;
	const method = VMESS_METHODS[String(proxy.cipher || 'auto').toLowerCase()] || 'none';
	const parts = [`vmess=${address}`, `method=${method}`, `password=${qxSafeParam(proxy.uuid ?? '')}`];
	appendV2RayTransport(parts, transport, proxy);
	// 非 0 的 alterId 对应旧版非 AEAD 认证，QX 需显式设置 aead=false
	if (Number(proxy.alterId) > 0) parts.push('aead=false');
	parts.push('fast-open=false', qxUdpRelay(proxy), `tag=${tag}`);
	return parts.join(', ');
}

function qxVless(proxy, address, tag) {
	// Reality 与 XTLS Vision flow 在 QX 官方示例配置中无标准参数支持
	if (proxy['reality-opts'] || proxy.flow) return null;
	const transport = qxTransport(proxy);
	if (!transport) return null;
	const parts = [`vless=${address}`, 'method=none', `password=${qxSafeParam(proxy.uuid ?? '')}`];
	appendV2RayTransport(parts, transport, proxy);
	parts.push('fast-open=false', qxUdpRelay(proxy), `tag=${tag}`);
	return parts.join(', ');
}

function qxTrojan(proxy, address, tag) {
	if (proxy['reality-opts'] || proxy.flow || proxy['ss-opts']?.enabled) return null;
	const network = String(proxy.network || 'tcp').toLowerCase();
	if (network !== 'tcp' && network !== 'ws') return null;
	const servername = qxSafeParam(proxy.servername || proxy.sni || '');
	const parts = [`trojan=${address}`, `password=${qxSafeParam(proxy.password ?? '')}`];

	if (network === 'ws') {
		// 按 QX 官方示例：Trojan 使用 WebSocket over TLS 时仅设置 obfs=wss 与 obfs-host，不叠加 over-tls / tls-host
		const wsOpts = proxy['ws-opts'] || {};
		const host = qxSafeParam(firstHeader(wsOpts.headers, 'Host', 'host') || servername || proxy.server);
		parts.push('obfs=wss');
		if (host) parts.push(`obfs-host=${host}`);
		parts.push(`obfs-uri=${qxSafeParam(wsOpts.path || '/')}`);
	} else {
		parts.push('over-tls=true');
		if (servername || proxy.server) parts.push(`tls-host=${servername || qxSafeParam(proxy.server)}`);
	}

	if (proxy['skip-cert-verify'] === true) {
		parts.push('tls-verification=false');
	} else {
		parts.push('tls-verification=true');
		const pin = qxCertPin(proxy);
		if (pin) parts.push(`tls-cert-sha256=${pin}`);
	}

	parts.push('fast-open=false', qxUdpRelay(proxy), `tag=${tag}`);
	return parts.join(', ');
}

function qxHttpLike(keyword, proxy, address, tag) {
	const parts = [`${keyword}=${address}`];
	if (proxy.username) parts.push(`username=${qxSafeParam(proxy.username)}`);
	if (proxy.password) parts.push(`password=${qxSafeParam(proxy.password)}`);
	const tls = proxy.tls === true || String(proxy.type || '').toLowerCase() === 'https';
	if (tls) {
		parts.push('over-tls=true');
		const tlsHost = qxSafeParam(proxy.servername || proxy.sni || '');
		if (tlsHost) parts.push(`tls-host=${tlsHost}`);
		parts.push(`tls-verification=${proxy['skip-cert-verify'] === true ? 'false' : 'true'}`);
		if (proxy['skip-cert-verify'] !== true) {
			const pin = qxCertPin(proxy);
			if (pin) parts.push(`tls-cert-sha256=${pin}`);
		}
	}
	parts.push('fast-open=false', `udp-relay=${proxy.udp === true ? 'true' : 'false'}`, `tag=${tag}`);
	return parts.join(', ');
}

function qxAnyTls(proxy, address, tag) {
	const parts = [`anytls=${address}`, `password=${qxSafeParam(proxy.password ?? '')}`, 'over-tls=true'];
	const servername = qxSafeParam(proxy.servername || proxy.sni || '');
	if (servername) parts.push(`tls-host=${servername}`);
	parts.push(`tls-verification=${proxy['skip-cert-verify'] === true ? 'false' : 'true'}`, `tag=${tag}`);
	return parts.join(', ');
}

function qxServerLine(proxy, tag) {
	if (!proxy || typeof proxy !== 'object') return null;
	const address = qxAddress(proxy.server, proxy.port);
	if (!address) return null;
	switch (String(proxy.type || '').toLowerCase()) {
		case 'ss':
		case 'shadowsocks':
			return qxShadowsocks(proxy, address, tag);
		case 'ssr':
			return qxShadowsocksR(proxy, address, tag);
		case 'vmess':
			return qxVmess(proxy, address, tag);
		case 'vless':
			return qxVless(proxy, address, tag);
		case 'trojan':
			return qxTrojan(proxy, address, tag);
		case 'http':
		case 'https':
			return qxHttpLike('http', proxy, address, tag);
		case 'socks5':
		case 'socks':
			return qxHttpLike('socks5', proxy, address, tag);
		case 'anytls':
			return qxAnyTls(proxy, address, tag);
		default:
			// Quantumult X 不支持 hysteria / hysteria2 / tuic / wireguard / snell / ssh / mieru
			return null;
	}
}

function allocateUniqueName(base, used) {
	let candidate = base;
	let suffix = 2;
	while (used.has(candidate)) {
		candidate = `${base} ${suffix}`;
		suffix += 1;
	}
	used.add(candidate);
	return candidate;
}

function buildServers(proxies) {
	const lines = [];
	const skipped = [];
	const usedTags = new Set();
	const serverEntries = [];

	for (const proxy of proxies) {
		const rawName = String(proxy?.name ?? 'unknown');
		const baseTag = qxText(proxy?.name, 'node');
		const tag = allocateUniqueName(baseTag, usedTags);
		const line = qxServerLine(proxy, tag);
		if (line) {
			lines.push(line);
			serverEntries.push({ rawName, tag, line, junk: JUNK_PROXY_PATTERN.test(rawName) });
		} else {
			usedTags.delete(tag);
			skipped.push(rawName);
		}
	}

	return { lines, skipped, usedTags, serverEntries };
}

// 构造 Clash filter / exclude-filter 的 JS 正则；支持常见的 (?i) 标志前缀。
function compileClashRegex(pattern) {
	const raw = String(pattern || '').trim();
	if (!raw) return null;
	let flags = 'u';
	let body = raw;
	if (body.startsWith('(?i)')) {
		flags = 'iu';
		body = body.slice(4);
	}
	try {
		return new RegExp(body, flags);
	} catch {
		try {
			return new RegExp(body, flags.replace('u', ''));
		} catch {
			return null;
		}
	}
}

function expandLocalCandidates(group, serverEntries) {
	const includeRegex = compileClashRegex(group.filter);
	const excludeRegex = compileClashRegex(group['exclude-filter']);
	const matched = [];
	for (const entry of serverEntries) {
		if (entry.junk && !includeRegex) continue;
		if (includeRegex && !includeRegex.test(entry.tag) && !includeRegex.test(entry.rawName)) continue;
		if (excludeRegex && (excludeRegex.test(entry.tag) || excludeRegex.test(entry.rawName))) continue;
		matched.push(entry.tag);
	}
	return matched;
}

// 将 Clash 的 filter / exclude-filter 合并为一条 QX server-tag-regex（供 remote 模式使用）。
// 纯排除型正则必须显式排除内置 direct/reject/proxy（避免整词匹配把内置策略带入候选）。
function qxServerTagRegex(group, extraExclude = '') {
	const include = String(group.filter || '').trim();
	const exclude = String(group['exclude-filter'] || '').trim();
	const mergeExclude = raw => {
		const body = raw.replace(/^\(\?i\)/, '').trim();
		const inner = body.startsWith('(') && body.endsWith(')') ? body.slice(1, -1) : body;
		return extraExclude ? `(?i)^(?!^${extraExclude}$)(?!.*(?:${inner})).+$` : `(?i)^(?!.*(?:${inner})).+$`;
	};
	if (include && !exclude) return include;
	if (!include && exclude) {
		return mergeExclude(exclude);
	}
	if (include && exclude) {
		const incBody = include.replace(/^\(\?i\)/, '').trim();
		const excBody = exclude.replace(/^\(\?i\)/, '').trim();
		const excInner = excBody.startsWith('(') && excBody.endsWith(')') ? excBody.slice(1, -1) : excBody;
		const builtinGuard = extraExclude ? `(?!^${extraExclude}$)` : '';
		return `(?i)^${builtinGuard}(?!.*(?:${excInner}))(?=.*(?:${incBody})).+$`;
	}
	return extraExclude ? `(?i)^(?!^${extraExclude}$).+$` : '.+';
}

function qxPolicyName(name, usedNames, reservedTags) {
	let candidate = qxText(name, 'Policy');
	if (QX_RESERVED_POLICIES.has(candidate.toLowerCase())) {
		candidate = `${candidate} 策略`;
	}
	if (reservedTags.has(candidate)) {
		candidate = `${candidate} 组`;
	}
	return allocateUniqueName(candidate, usedNames);
}

function qxPolicyFor(raw, groupMap) {
	const value = String(raw ?? '').trim();
	if (!value) return null;
	const upper = value.toUpperCase();
	if (upper === 'DIRECT' || upper === 'PASS') return 'direct';
	if (upper === 'REJECT' || upper === 'REJECT-DROP') return 'reject';
	if (upper === 'PROXY') return 'proxy';
	return groupMap.get(value) || null;
}

function qxImgUrl(group) {
	const icon = String(group?.icon || '').trim();
	// QX iOS 策略图标支持 PNG/JPG/SF Symbol，不支持 SVG，跳过 .svg 以防图标空白
	if (!/^https?:\/\//i.test(icon) || /[\r\n,]/.test(icon) || /\.svg(\?.*)?$/i.test(icon)) return '';
	return icon;
}

function escapeRegex(text) {
	return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPolicies(clashGroups, serverEntries, { useRemote, remoteResourceTag = '' }) {
	const usedPolicyNames = new Set();
	const reservedTags = useRemote ? new Set() : new Set(serverEntries.map(entry => entry.tag));
	const groupMap = new Map();
	for (const group of clashGroups) {
		groupMap.set(group.name, qxPolicyName(group.name, usedPolicyNames, reservedTags));
	}

	const rawTagToTag = new Map(serverEntries.map(entry => [entry.rawName, entry.tag]));
	const lines = [];

	for (const group of clashGroups) {
		const policyName = groupMap.get(group.name);
		const groupType = String(group.type || 'select').toLowerCase();
		const isIncludeAll = Boolean(group['include-all-proxies'] || group['include-all'] || group.filter || group['exclude-filter']);
		const imgUrl = qxImgUrl(group);

		// 解析显式声明的成员（子策略 / 内置策略 / 本地节点名）
		const explicit = [];
		const seen = new Set();
		const addCandidate = candidate => {
			if (!candidate || candidate === policyName || seen.has(candidate)) return;
			seen.add(candidate);
			explicit.push(candidate);
		};

		for (const member of group.proxies || []) {
			const mapped = qxPolicyFor(member, groupMap);
			if (mapped) {
				addCandidate(mapped);
			} else if (!useRemote && rawTagToTag.has(member)) {
				addCandidate(rawTagToTag.get(member));
			}
		}

		let qxType = 'static';
		if (groupType === 'url-test') qxType = 'url-latency-benchmark';
		else if (groupType === 'fallback') qxType = 'available';
		else if (groupType === 'load-balance') qxType = 'round-robin';

		const params = [];

		// QX 的 url-latency-benchmark 若使用宽泛负向正则（如 `(?i)^(?!.*(...)).+$`），
		// 在部分版本里会把内置 `direct` 也纳入候选导致自动优选直连，这里同时显式排除 `direct` / `reject` / `proxy`。
		const excludeBuiltins = '(?:direct|reject|proxy)';
		if (useRemote && isIncludeAll) {
			// remote 模式：用 resource-tag-regex 限定只匹配远程订阅资源，并用 server-tag-regex 按地区筛选
			params.push(...explicit);
			if (remoteResourceTag) {
				params.push(`resource-tag-regex=^${escapeRegex(remoteResourceTag)}$`);
			}
			params.push(`server-tag-regex=${qxServerTagRegex(group, excludeBuiltins)}`);
		} else if (!useRemote && isIncludeAll) {
			// local 模式：直接展开匹配当前集合的本地节点 tag，避免依赖 regex 兼容差异
			for (const tag of expandLocalCandidates(group, serverEntries)) {
				addCandidate(tag);
			}
			params.push(...explicit);
		} else {
			params.push(...explicit);
		}

		// 若展开后没有任何有效候选（例如当前集合缺少某地区节点），回退到内置 proxy / direct 防止 QX 报错
		if (params.length === 0) {
			qxType = 'static';
			params.push('proxy', 'direct');
		}

		if (qxType === 'url-latency-benchmark') {
			const interval = Math.max(Number(group.interval) || 600, 300);
			const tolerance = Number.isFinite(Number(group.tolerance)) ? Number(group.tolerance) : 80;
			params.push(`check-interval=${interval}`, `tolerance=${tolerance}`, 'alive-checking=false');
		}

		if (imgUrl) params.push(`img-url=${imgUrl}`);
		lines.push(`${qxType} = ${policyName}, ${params.join(', ')}`);
	}

	return { groupMap, lines };
}

function buildGeneral(config) {
	const dns = config?.dns || {};
	const fakeIpFilter = Array.isArray(dns['fake-ip-filter']) ? dns['fake-ip-filter'] : [];
	const exclusion = [];
	const seen = new Set();
	const addExclusion = item => {
		const cleaned = qxSafeParam(item);
		if (!cleaned || seen.has(cleaned)) return;
		seen.add(cleaned);
		exclusion.push(cleaned);
	};

	for (const item of QX_DEFAULT_DNS_EXCLUSION) addExclusion(item);
	for (const item of fakeIpFilter) {
		const text = String(item || '').trim();
		if (!text || text.startsWith('rule-set:') || text.startsWith('geosite:')) continue;
		// Clash 的 +.example.com 转写为 QX 的 *.example.com
		addExclusion(text.startsWith('+.') ? `*.${text.slice(2)}` : text);
	}

	return [
		`network_check_url = ${QX_NETWORK_CHECK_URL}`,
		`server_check_url = ${QX_CHECK_URL}`,
		'server_check_timeout = 5000',
		'running_mode_trigger = filter, filter',
		`dns_exclusion_list = ${exclusion.join(', ')}`,
		'dns_reject_domain_behavior = no-error-no-answer',
		`excluded_routes = ${QX_EXCLUDED_ROUTES.join(', ')}`,
		'icmp_auto_reply = true'
	];
}

function extractDohServers(list) {
	if (!Array.isArray(list)) return [];
	return list
		.map(item => String(item || '').trim())
		.filter(item => /^https:\/\//i.test(item) && !/[\r\n,]/.test(item));
}

function extractPlainDnsServers(list) {
	if (!Array.isArray(list)) return [];
	return list
		.map(item => String(item || '').trim())
		.filter(item => /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/.test(item));
}

function buildDns(config) {
	const dns = config?.dns || {};
	const lines = [];

	// 遵循源配置的 ipv6 开关，只在显式关闭时输出 no-ipv6
	const ipv6Disabled = config?.ipv6 === false || dns.ipv6 === false;
	if (ipv6Disabled) lines.push('no-ipv6');

	// QX 的 [dns] 只用于直连和规则判定（走代理的域名由远端解析），优先采用直连 DoH
	const directDoh = extractDohServers(dns['direct-nameserver']);
	const fallbackDoh = extractDohServers(dns['proxy-server-nameserver']);
	const generalDoh = extractDohServers(dns.nameserver);
	const dohList = directDoh.length ? directDoh : (fallbackDoh.length ? fallbackDoh : generalDoh);

	if (dohList.length > 0) {
		lines.push('no-system');
		lines.push('prefer-doh3');
		lines.push('circumvent-ipv4-answer = 127.0.0.1, 0.0.0.0');
		if (ipv6Disabled) lines.push('circumvent-ipv6-answer = ::1, ::');
		lines.push(`doh-server = ${[...new Set(dohList)].join(', ')}`);
	} else {
		const plain = extractPlainDnsServers(dns['default-nameserver']);
		const servers = plain.length ? plain : ['223.5.5.5', '119.29.29.29'];
		lines.push('circumvent-ipv4-answer = 127.0.0.1, 0.0.0.0');
		for (const server of [...new Set(servers)]) {
			lines.push(`server = ${server}`);
		}
	}

	// 将 nameserver-policy 中显式域名规则（非 rule-set）映射为 QX 域名分流 DNS
	const policy = dns['nameserver-policy'];
	if (policy && typeof policy === 'object') {
		for (const [key, value] of Object.entries(policy)) {
			const pattern = String(key || '').trim();
			if (!pattern || pattern.startsWith('rule-set:') || pattern.startsWith('geosite:')) continue;
			const qxPattern = pattern.startsWith('+.') ? `*.${pattern.slice(2)}` : pattern;
			const targets = Array.isArray(value) ? value : [value];
			const domainDoh = extractDohServers(targets);
			if (domainDoh.length > 0) {
				lines.push(`doh-server = /${qxPattern}/${domainDoh[0]}`);
				continue;
			}
			const domainPlain = extractPlainDnsServers(targets);
			if (domainPlain.length > 0) {
				lines.push(`server = /${qxPattern}/${domainPlain[0]}`);
			} else if (targets.includes('system')) {
				lines.push(`server = /${qxPattern}/system`);
			}
		}
	}

	return lines;
}

function qxListUrl(entry) {
	return entry.url || `${QX_LIST_BASE}/${entry.list}/${entry.list}.list`;
}

function buildFilterSections(config, groupMap) {
	const remoteLines = [];
	const localLines = [];
	const seenRemoteUrls = new Set();
	let finalLine = '';
	let privateDomainAdded = false;
	let privateIpAdded = false;

	// 按源配置保留规则顺序：域名规则优先于 IP 规则，私网规则就地展开
	for (const rawRule of config.rules || []) {
		const parts = String(rawRule).split(',').map(part => part.trim());
		const type = (parts[0] || '').toUpperCase();
		if (!type) continue;

		if (type === 'MATCH') {
			const policy = qxPolicyFor(parts[1], groupMap) || 'proxy';
			finalLine = `final, ${policy}`;
			continue;
		}

		const noResolve = parts.length >= 4 && parts[parts.length - 1].toLowerCase() === 'no-resolve';
		const policyRaw = parts[parts.length - (noResolve ? 2 : 1)];
		const policy = qxPolicyFor(policyRaw, groupMap);
		const value = parts[1];

		if (type === 'RULE-SET') {
			const mapping = QX_RULE_SETS[value];
			if (mapping === undefined) continue;
			if (mapping === null) {
				if (value === 'private_domain' && !privateDomainAdded) {
					privateDomainAdded = true;
					localLines.push('host-suffix, lan, direct', 'host-suffix, local, direct');
				} else if (value === 'private_ip' && !privateIpAdded) {
					privateIpAdded = true;
					for (const cidr of QX_PRIVATE_IPV4) localLines.push(`ip-cidr, ${cidr}, direct, no-resolve`);
					for (const cidr of QX_PRIVATE_IPV6) localLines.push(`ip6-cidr, ${cidr}, direct, no-resolve`);
				}
				continue;
			}
			if (!policy) continue;
			for (const entry of mapping) {
				const url = qxListUrl(entry);
				if (seenRemoteUrls.has(url)) continue;
				seenRemoteUrls.add(url);
				const tag = qxText(entry.tag || entry.list, 'Rules');
				remoteLines.push(`${url}, tag=${tag}, force-policy=${policy}, update-interval=${QX_DEFAULT_UPDATE_INTERVAL}, opt-parser=false, enabled=true`);
			}
			continue;
		}

		if (!policy || !value) continue;

		switch (type) {
			case 'DOMAIN-SUFFIX':
				localLines.push(`host-suffix, ${value}, ${policy}`);
				break;
			case 'DOMAIN':
				localLines.push(`host, ${value}, ${policy}`);
				break;
			case 'DOMAIN-KEYWORD':
				localLines.push(`host-keyword, ${value}, ${policy}`);
				break;
			case 'IP-CIDR':
				localLines.push(`ip-cidr, ${value}, ${policy}${noResolve ? ', no-resolve' : ''}`);
				break;
			case 'IP-CIDR6':
				localLines.push(`ip6-cidr, ${value}, ${policy}${noResolve ? ', no-resolve' : ''}`);
				break;
			case 'GEOIP':
				localLines.push(`geoip, ${String(value).toLowerCase()}, ${policy}`);
				break;
			case 'IP-ASN':
				localLines.push(`ip-asn, ${value}, ${policy}${noResolve ? ', no-resolve' : ''}`);
				break;
			default:
				break;
		}
	}

	// 注意：QX 的 [filter_local] 优先级高于 [filter_remote]。
	// 源配置中的 `DOMAIN-SUFFIX,cn,DIRECT` 在 mihomo 里位于大部分国外 RULE-SET 之后；
	// 直接放在 [filter_local] 里仍可与前置的 `host-suffix, googleapis.cn, Google` 配合使用，
	// 但可能提前拦截其他命中远程列表的 `.cn` 域名（极少数）。保留源规则顺序供实测核对。
	localLines.push(finalLine || 'final, proxy');

	return { remoteLines, localLines };
}

function normalizeRemoteUrl(remote) {
	const value = String(remote || '').trim();
	if (!value || !/^https?:\/\//i.test(value) || /[\r\n,]/.test(value)) return '';
	return value;
}

export function toQuantumultXConfig(name, config, options = {}) {
	const { part = 'servers', remote = '', remoteTag = '' } = options || {};
	const proxies = Array.isArray(config?.proxies) ? config.proxies : [];
	const { lines: serverLines, skipped, serverEntries } = buildServers(proxies);

	if (part === 'servers') {
		return {
			text: serverLines.length ? `${serverLines.join('\n')}\n` : '',
			skipped,
			policyCount: 0,
			ruleCount: 0,
			remoteRuleCount: 0
		};
	}

	const remoteUrl = normalizeRemoteUrl(remote);
	const useRemote = Boolean(remoteUrl);

	// local 模式下如果没有任何受支持的节点，返回空文本让上层返回 400 提示
	if (!useRemote && serverLines.length === 0) {
		return { text: '', skipped, policyCount: 0, ruleCount: 0, remoteRuleCount: 0 };
	}

	const safeName = qxText(name, 'ClashSub');
	const remoteResourceTag = useRemote ? qxText(remoteTag || safeName, 'Subscription') : '';
	const clashGroups = Array.isArray(config?.['proxy-groups']) ? config['proxy-groups'] : [];
	const generalLines = buildGeneral(config);
	const dnsLines = buildDns(config);
	const { groupMap, lines: policyLines } = buildPolicies(clashGroups, serverEntries, { useRemote, remoteResourceTag });
	const { remoteLines, localLines } = buildFilterSections(config, groupMap);

	const sections = [
		`# Quantumult X 配置：${safeName}`,
		`# 模式：${useRemote ? 'server_remote + 正则策略' : 'server_local + 显式节点策略'}`,
		'',
		'[general]',
		...generalLines,
		'',
		'[dns]',
		...dnsLines,
		'',
		'[policy]',
		...policyLines
	];

	if (useRemote) {
		sections.push(
			'',
			'[server_local]',
			'; 当前使用 [server_remote] 订阅节点；如需本地节点请改用未带 remote 参数的链接',
			'',
			'[server_remote]',
			`${remoteUrl}, tag=${remoteResourceTag}, update-interval=${QX_DEFAULT_UPDATE_INTERVAL}, opt-parser=false, enabled=true`
		);
	} else {
		sections.push(
			'',
			'[server_local]',
			...serverLines,
			'',
			'[server_remote]',
			';https://YOUR_QX_SUBSCRIPTION_URL, tag=My Subscription, update-interval=86400, opt-parser=false, enabled=true'
		);
	}

	sections.push(
		'',
		'[filter_remote]',
		...(remoteLines.length ? remoteLines : ['; 无远程规则集']),
		'',
		'[filter_local]',
		...localLines,
		'',
		'[rewrite_local]',
		'',
		'[rewrite_remote]',
		'',
		'[task_local]',
		'',
		'[http_backend]',
		'',
		'[mitm]'
	);

	return {
		text: `${sections.join('\n')}\n`,
		skipped,
		policyCount: policyLines.length,
		ruleCount: localLines.length,
		remoteRuleCount: remoteLines.length
	};
}
