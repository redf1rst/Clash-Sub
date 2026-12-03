// Surge 配置转写：将规范 Mihomo 配置转为 Surge 官方 .conf 格式。

const SURGE_RULE_BASE = 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Surge';
const SURGE_ADS_RULE = 'https://raw.githubusercontent.com/TG-Twilight/AWAvenue-Ads-Rule/main/Filters/AWAvenue-Ads-Rule-Surge-RULE-SET.list';
const TEST_URL = 'http://www.gstatic.com/generate_204';
const JUNK_PROXY_PATTERN = /(剩余流量|套餐到期|到期时间|距离下次|流量重置|重置时间|套餐流量|官网地址|官方网址)/;

const SURGE_RULE_SETS = {
	google_domain: [{ list: 'Google' }],
	google_ip: [{ list: 'Google' }],
	advertising_ads: [{ url: SURGE_ADS_RULE }],
	'Advertising-ads': [{ url: SURGE_ADS_RULE }],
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
	private_domain: 'LAN',
	private_ip: 'LAN',
	fakeip_filter: null,
	stun_domain: null
};

function cleanName(value, fallback = 'Node') {
	const text = String(value ?? '')
		.replace(/[\r\n\t=,]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return text || fallback;
}

function safeParam(value) {
	return String(value ?? '').replace(/[\r\n,]+/g, '').trim();
}

function quoteIfNeeded(value) {
	const text = String(value ?? '').replace(/[\r\n]+/g, '');
	if (/[,"=]/.test(text)) return `"${text.replace(/"/g, '\\"')}"`;
	return text;
}

function firstHeader(headers, ...names) {
	if (!headers || typeof headers !== 'object') return '';
	for (const name of names) {
		const v = headers[name];
		if (Array.isArray(v) && v.length) return String(v[0]);
		if (typeof v === 'string' && v) return v;
	}
	return '';
}

function compileRegex(pattern) {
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

function allocateUnique(base, used) {
	let name = base;
	let idx = 2;
	while (used.has(name)) {
		name = `${base} ${idx++}`;
	}
	used.add(name);
	return name;
}

function toSurgeProxyEntry(proxy, name, wgSections) {
	if (!proxy || typeof proxy !== 'object') return null;
	const server = safeParam(proxy.server);
	const port = Number(proxy.port);
	if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

	const type = String(proxy.type || '').toLowerCase();
	const sni = safeParam(proxy.servername || proxy.sni || '');
	const skipCert = proxy['skip-cert-verify'] === true;

	switch (type) {
		case 'ss':
		case 'shadowsocks': {
			const parts = [
				`${name} = ss`, server, String(port),
				`encrypt-method=${safeParam(proxy.cipher || 'aes-128-gcm')}`,
				`password=${quoteIfNeeded(proxy.password ?? '')}`
			];
			const plugin = String(proxy.plugin || '').toLowerCase();
			const opts = proxy['plugin-opts'] || {};
			if (plugin === 'obfs' || plugin === 'obfs-local') {
				parts.push(`obfs=${safeParam(opts.mode || 'http')}`);
				if (opts.host) parts.push(`obfs-host=${safeParam(opts.host)}`);
				if (opts.path) parts.push(`obfs-uri=${safeParam(opts.path)}`);
			}
			if (proxy.udp !== false) parts.push('udp-relay=true');
			return parts.join(', ');
		}
		case 'vmess': {
			const network = String(proxy.network || 'tcp').toLowerCase();
			if (network !== 'tcp' && network !== 'ws') return null;
			const parts = [
				`${name} = vmess`, server, String(port),
				`username=${safeParam(proxy.uuid ?? '')}`,
				`encrypt-method=${safeParam(proxy.cipher || 'auto')}`
			];
			if (Number(proxy.alterId) === 0 || proxy.alterId === undefined) parts.push('vmess-aead=true');
			if (network === 'ws') {
				const ws = proxy['ws-opts'] || {};
				parts.push('ws=true');
				if (ws.path) parts.push(`ws-path=${safeParam(ws.path)}`);
				const host = firstHeader(ws.headers, 'Host', 'host');
				if (host) parts.push(`ws-headers=Host:${safeParam(host)}`);
			}
			if (proxy.tls === true) {
				parts.push('tls=true');
				if (sni) parts.push(`sni=${sni}`);
				if (skipCert) parts.push('skip-cert-verify=true');
			}
			return parts.join(', ');
		}
		case 'trojan': {
			const network = String(proxy.network || 'tcp').toLowerCase();
			if (network !== 'tcp' && network !== 'ws') return null;
			const parts = [
				`${name} = trojan`, server, String(port),
				`password=${quoteIfNeeded(proxy.password ?? '')}`
			];
			if (sni) parts.push(`sni=${sni}`);
			if (skipCert) parts.push('skip-cert-verify=true');
			if (network === 'ws') {
				const ws = proxy['ws-opts'] || {};
				parts.push('ws=true');
				if (ws.path) parts.push(`ws-path=${safeParam(ws.path)}`);
				const host = firstHeader(ws.headers, 'Host', 'host');
				if (host) parts.push(`ws-headers=Host:${safeParam(host)}`);
			}
			return parts.join(', ');
		}
		case 'snell': {
			const parts = [
				`${name} = snell`, server, String(port),
				`psk=${quoteIfNeeded(proxy.psk || '')}`,
				`version=${Number(proxy.version) || 4}`
			];
			if (proxy['obfs-opts']?.mode) {
				parts.push(`obfs=${safeParam(proxy['obfs-opts'].mode)}`);
				if (proxy['obfs-opts'].host) parts.push(`obfs-host=${safeParam(proxy['obfs-opts'].host)}`);
			}
			return parts.join(', ');
		}
		case 'tuic': {
			const isV5 = Boolean(proxy.uuid);
			const parts = [`${name} = ${isV5 ? 'tuic-v5' : 'tuic'}`, server, String(port)];
			if (isV5) {
				parts.push(`uuid=${safeParam(proxy.uuid)}`, `password=${quoteIfNeeded(proxy.password || '')}`);
			} else {
				parts.push(`token=${quoteIfNeeded(proxy.token || proxy.password || '')}`);
			}
			if (sni) parts.push(`sni=${sni}`);
			if (Array.isArray(proxy.alpn) && proxy.alpn.length) parts.push(`alpn=${safeParam(proxy.alpn[0])}`);
			if (skipCert) parts.push('skip-cert-verify=true');
			return parts.join(', ');
		}
		case 'hysteria2': {
			const parts = [
				`${name} = hysteria2`, server, String(port),
				`password=${quoteIfNeeded(proxy.password || proxy.auth || '')}`
			];
			if (sni) parts.push(`sni=${sni}`);
			if (skipCert) parts.push('skip-cert-verify=true');
			if (proxy.down) {
				const mbps = parseInt(String(proxy.down), 10);
				if (Number.isFinite(mbps) && mbps > 0) parts.push(`download-bandwidth=${mbps}`);
			}
			if (proxy.ports) parts.push(`port-hopping=${safeParam(String(proxy.ports).replace(/,/g, ';'))}`);
			if (proxy['hop-interval']) parts.push(`port-hopping-interval=${Number(proxy['hop-interval'])}`);
			return parts.join(', ');
		}
		case 'anytls': {
			const parts = [
				`${name} = anytls`, server, String(port),
				`password=${quoteIfNeeded(proxy.password || '')}`
			];
			if (sni) parts.push(`sni=${sni}`);
			if (skipCert) parts.push('skip-cert-verify=true');
			return parts.join(', ');
		}
		case 'http':
		case 'https': {
			const proto = proxy.tls === true || type === 'https' ? 'https' : 'http';
			const parts = [`${name} = ${proto}`, server, String(port)];
			if (proxy.username) parts.push(`username=${quoteIfNeeded(proxy.username)}`);
			if (proxy.password) parts.push(`password=${quoteIfNeeded(proxy.password)}`);
			if (proto === 'https') {
				if (sni) parts.push(`sni=${sni}`);
				if (skipCert) parts.push('skip-cert-verify=true');
			}
			return parts.join(', ');
		}
		case 'socks5':
		case 'socks': {
			const proto = proxy.tls === true ? 'socks5-tls' : 'socks5';
			const parts = [`${name} = ${proto}`, server, String(port)];
			if (proxy.username) parts.push(`username=${quoteIfNeeded(proxy.username)}`);
			if (proxy.password) parts.push(`password=${quoteIfNeeded(proxy.password)}`);
			if (proxy.udp !== false) parts.push('udp-relay=true');
			if (proto === 'socks5-tls' && skipCert) parts.push('skip-cert-verify=true');
			return parts.join(', ');
		}
		case 'wireguard': {
			const secName = `WG_${wgSections.length + 1}`;
			const endpoint = server.includes(':') && !server.startsWith('[') ? `[${server}]:${port}` : `${server}:${port}`;
			const peerFields = [`public-key = ${proxy['public-key'] || ''}`, 'allowed-ips = "0.0.0.0/0, ::/0"', `endpoint = ${endpoint}`];
			if (proxy['pre-shared-key']) peerFields.push(`preshared-key = ${proxy['pre-shared-key']}`);
			if (Array.isArray(proxy.reserved) && proxy.reserved.length) peerFields.push(`client-id = ${proxy.reserved.join('/')}`);
			const secLines = [`[WireGuard ${secName}]`];
			if (proxy['private-key']) secLines.push(`private-key = ${proxy['private-key']}`);
			if (proxy.ip) secLines.push(`self-ip = ${proxy.ip}`);
			if (proxy.ipv6) secLines.push(`self-ip-v6 = ${proxy.ipv6}`);
			if (proxy.mtu) secLines.push(`mtu = ${Number(proxy.mtu)}`);
			secLines.push(`peer = (${peerFields.join(', ')})`);
			wgSections.push(secLines.join('\n'));
			return `${name} = wireguard, section-name=${secName}`;
		}
		default:
			// Surge 不原生支持 SSR / Hysteria v1 / Mieru / SSH / VLESS(需官方新版或特定版本)
			return null;
	}
}

function buildSurgeGeneral(config) {
	const dns = config?.dns || {};
	const ipv6 = config?.ipv6 !== false && dns.ipv6 !== false;
	const plain = (dns['default-nameserver'] || []).filter(s => typeof s === 'string' && !s.includes('://'));
	const doh = (dns['direct-nameserver'] || dns.nameserver || []).filter(s => typeof s === 'string' && /^https:\/\//i.test(s));

	const lines = [
		'loglevel = notify',
		`ipv6 = ${ipv6 ? 'true' : 'false'}`,
		`dns-server = ${(plain.length ? plain : ['223.5.5.5', '1.12.12.12']).join(', ')}`
	];
	if (doh.length) lines.push(`encrypted-dns-server = ${[...new Set(doh)].join(', ')}`);
	lines.push(
		`internet-test-url = ${TEST_URL}`,
		`proxy-test-url = ${TEST_URL}`,
		'skip-proxy = 127.0.0.1, 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, 100.64.0.0/10, localhost, *.local'
	);
	return lines;
}

function mapPolicyName(raw, groupMap) {
	const v = String(raw || '').trim();
	if (!v) return null;
	const upper = v.toUpperCase();
	if (upper === 'DIRECT' || upper === 'PASS') return 'DIRECT';
	if (upper === 'REJECT' || upper === 'REJECT-DROP') return 'REJECT';
	return groupMap.get(v) || null;
}

export function toSurgeConfig(name, config) {
	const proxies = Array.isArray(config?.proxies) ? config.proxies : [];
	const usedNodeNames = new Set();
	const proxyLines = [];
	const wgSections = [];
	const entries = [];
	const skipped = [];

	for (const proxy of proxies) {
		const rawName = String(proxy?.name ?? 'unknown');
		if (JUNK_PROXY_PATTERN.test(rawName)) {
			skipped.push(rawName);
			continue;
		}
		const safe = allocateUnique(cleanName(rawName, 'Node'), usedNodeNames);
		const line = toSurgeProxyEntry(proxy, safe, wgSections);
		if (line) {
			proxyLines.push(line);
			entries.push({ rawName, name: safe });
		} else {
			usedNodeNames.delete(safe);
			skipped.push(rawName);
		}
	}

	if (proxyLines.length === 0) {
		return { text: '', skipped, proxyCount: 0 };
	}

	const clashGroups = Array.isArray(config?.['proxy-groups']) ? config['proxy-groups'] : [];
	const usedGroupNames = new Set(usedNodeNames);
	const groupMap = new Map();
	for (const group of clashGroups) {
		groupMap.set(group.name, allocateUnique(cleanName(group.name, 'Group'), usedGroupNames));
	}
	const rawToSafe = new Map(entries.map(e => [e.rawName, e.name]));

	const groupLines = [];
	for (const group of clashGroups) {
		const gName = groupMap.get(group.name);
		const rawType = String(group.type || 'select').toLowerCase();
		let surgeType = 'select';
		if (rawType === 'url-test') surgeType = 'url-test';
		else if (rawType === 'fallback') surgeType = 'fallback';
		else if (rawType === 'load-balance') surgeType = 'load-balance';

		const members = [];
		const seen = new Set();
		const pushMember = m => {
			if (!m || m === gName || seen.has(m)) return;
			seen.add(m);
			members.push(m);
		};

		for (const m of group.proxies || []) {
			const mapped = mapPolicyName(m, groupMap);
			if (mapped) pushMember(mapped);
			else if (rawToSafe.has(m)) pushMember(rawToSafe.get(m));
		}

		if (group['include-all-proxies'] || group['include-all'] || group.filter || group['exclude-filter']) {
			const inc = compileRegex(group.filter);
			const exc = compileRegex(group['exclude-filter']);
			for (const entry of entries) {
				if (inc && !inc.test(entry.name) && !inc.test(entry.rawName)) continue;
				if (exc && (exc.test(entry.name) || exc.test(entry.rawName))) continue;
				pushMember(entry.name);
			}
		}

		if (members.length === 0) {
			surgeType = 'select';
			members.push('DIRECT');
		}

		const parts = [`${gName} = ${surgeType}`, ...members];
		if (surgeType === 'url-test' || surgeType === 'fallback' || surgeType === 'load-balance') {
			parts.push(`url=${group.url || TEST_URL}`);
			parts.push(`interval=${Number(group.interval) || 300}`);
			if (surgeType === 'url-test') parts.push(`tolerance=${Number(group.tolerance) || 80}`);
		}
		groupLines.push(parts.join(', '));
	}

	const ruleProviders = config?.['rule-providers'] || {};
	const ruleLines = [];
	const seenRuleSets = new Set();
	let finalPolicy = '';
	let lanAdded = false;

	for (const rawRule of config?.rules || []) {
		const parts = String(rawRule).split(',').map(p => p.trim());
		const rtype = (parts[0] || '').toUpperCase();
		if (!rtype) continue;

		if (rtype === 'MATCH' || rtype === 'FINAL') {
			finalPolicy = mapPolicyName(parts[1], groupMap) || groupMap.values().next().value || 'DIRECT';
			continue;
		}

		const noResolve = parts.length >= 4 && parts[parts.length - 1].toLowerCase() === 'no-resolve';
		const policy = mapPolicyName(parts[parts.length - (noResolve ? 2 : 1)], groupMap);
		const value = parts[1];

		if (rtype === 'RULE-SET') {
			const mapped = SURGE_RULE_SETS[value];
			if (mapped === 'LAN') {
				if (!lanAdded) {
					lanAdded = true;
					ruleLines.push('RULE-SET,LAN,DIRECT');
				}
				continue;
			}
			if (mapped === null) continue;
			if (!policy) continue;
			if (Array.isArray(mapped)) {
				for (const item of mapped) {
					const url = item.url || `${SURGE_RULE_BASE}/${item.list}/${item.list}.list`;
					const key = `${url}|${policy}`;
					if (seenRuleSets.has(key)) continue;
					seenRuleSets.add(key);
					ruleLines.push(`RULE-SET,${url},${policy}`);
				}
				continue;
			}
			const customProvider = ruleProviders[value];
			if (customProvider?.url && !/\.mrs(\?|$)/i.test(customProvider.url)) {
				const key = `${customProvider.url}|${policy}`;
				if (!seenRuleSets.has(key)) {
					seenRuleSets.add(key);
					ruleLines.push(`RULE-SET,${customProvider.url},${policy}`);
				}
			}
			continue;
		}

		if (!policy || !value) continue;
		if (['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'GEOIP', 'PROCESS-NAME', 'SRC-IP', 'DEST-PORT', 'IP-ASN'].includes(rtype)) {
			ruleLines.push(`${rtype},${value},${policy}`);
		} else if (rtype === 'IP-CIDR' || rtype === 'IP-CIDR6') {
			ruleLines.push(`${rtype},${value},${policy}${noResolve ? ',no-resolve' : ''}`);
		}
	}

	ruleLines.push(`FINAL,${finalPolicy || groupMap.values().next().value || 'DIRECT'}`);

	const sections = [
		`# Surge 配置：${cleanName(name, 'ClashSub')}`,
		'',
		'[General]',
		...buildSurgeGeneral(config),
		'',
		'[Proxy]',
		...proxyLines
	];

	if (wgSections.length) {
		sections.push('', ...wgSections);
	}

	sections.push(
		'',
		'[Proxy Group]',
		...groupLines,
		'',
		'[Rule]',
		...ruleLines,
		''
	);

	return {
		text: sections.join('\n'),
		skipped,
		proxyCount: proxyLines.length
	};
}
