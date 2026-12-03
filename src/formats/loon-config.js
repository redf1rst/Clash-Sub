// Loon 配置转写：将规范 Mihomo 配置转为 Loon 官方 .conf 格式。

const LOON_RULE_BASE = 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Loon';
const LOON_ADS_RULE = 'https://raw.githubusercontent.com/TG-Twilight/AWAvenue-Ads-Rule/main/Filters/AWAvenue-Ads-Rule-Surge-RULE-SET.list';
const TEST_URL = 'http://www.gstatic.com/generate_204';
const JUNK_PROXY_PATTERN = /(剩余流量|套餐到期|到期时间|距离下次|流量重置|重置时间|套餐流量|官网地址|官方网址)/;

// Mihomo .mrs 规则集在 Loon 中对应的公开规则列表
const LOON_RULE_SETS = {
	google_domain: [{ list: 'Google' }],
	google_ip: [{ list: 'Google' }],
	advertising_ads: [{ url: LOON_ADS_RULE, tag: 'AWAvenue Ads' }],
	'Advertising-ads': [{ url: LOON_ADS_RULE, tag: 'AWAvenue Ads' }],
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

const PRIVATE_CIDRS_V4 = ['10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16'];
const PRIVATE_CIDRS_V6 = ['fc00::/7', 'fe80::/10'];

function cleanName(value, fallback = 'Node') {
	const text = String(value ?? '')
		.replace(/[\r\n\t=,]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return text || fallback;
}

function quoteVal(value) {
	return `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, '')}"`;
}

function safeParam(value) {
	return String(value ?? '').replace(/[\r\n,]+/g, '').trim();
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

function appendCommonTlsParams(parts, proxy, defaultTls = false) {
	const hasTls = defaultTls || proxy.tls === true || Boolean(proxy['reality-opts']);
	if (!defaultTls) {
		parts.push(`over-tls=${hasTls ? 'true' : 'false'}`);
	}
	const sni = safeParam(proxy.servername || proxy.sni || '');
	if (hasTls && sni) parts.push(`sni=${sni}`);
	if (hasTls && proxy['skip-cert-verify'] === true) parts.push('skip-cert-verify=true');
	if (proxy['client-fingerprint']) parts.push(`tls-profile=${safeParam(proxy['client-fingerprint'])}`);
	if (Array.isArray(proxy.alpn) && proxy.alpn.length) parts.push(`alpn=${quoteVal(proxy.alpn.join(','))}`);
	if (proxy['reality-opts']?.['public-key']) {
		parts.push(`public-key=${quoteVal(proxy['reality-opts']['public-key'])}`);
		if (proxy['reality-opts']['short-id']) parts.push(`short-id=${safeParam(proxy['reality-opts']['short-id'])}`);
	}
}

function appendTransportParams(parts, proxy) {
	const network = String(proxy.network || 'tcp').toLowerCase();
	if (network === 'ws') {
		const ws = proxy['ws-opts'] || {};
		const host = firstHeader(ws.headers, 'Host', 'host');
		parts.push('transport=ws');
		parts.push(`path=${safeParam(ws.path || '/')}`);
		if (host) parts.push(`host=${safeParam(host)}`);
		return true;
	}
	if (network === 'grpc') {
		parts.push('transport=grpc');
		const svc = proxy['grpc-opts']?.['grpc-service-name'];
		if (svc) parts.push(`path=${safeParam(svc)}`);
		return true;
	}
	if (network === 'http') {
		const httpOpts = proxy['http-opts'] || {};
		const host = firstHeader(httpOpts.headers, 'Host', 'host');
		const path = Array.isArray(httpOpts.path) ? httpOpts.path[0] : httpOpts.path;
		parts.push('transport=http');
		parts.push(`path=${safeParam(path || '/')}`);
		if (host) parts.push(`host=${safeParam(host)}`);
		return true;
	}
	if (network === 'tcp') {
		parts.push('transport=tcp');
		return true;
	}
	return false;
}

function toLoonProxyLine(proxy, name) {
	if (!proxy || typeof proxy !== 'object') return null;
	const server = safeParam(proxy.server);
	const port = Number(proxy.port);
	if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

	const type = String(proxy.type || '').toLowerCase();
	const udpPart = `udp=${proxy.udp === false ? 'false' : 'true'}`;

	switch (type) {
		case 'ss':
		case 'shadowsocks': {
			const method = safeParam(proxy.cipher || 'aes-128-gcm');
			const parts = [`${name} = Shadowsocks`, server, String(port), method, quoteVal(proxy.password ?? '')];
			const plugin = String(proxy.plugin || '').toLowerCase();
			const opts = proxy['plugin-opts'] || {};
			if (plugin === 'obfs' || plugin === 'obfs-local') {
				const mode = String(opts.mode || 'http').toLowerCase();
				parts.push(`obfs-name=${mode}`);
				if (opts.host) parts.push(`obfs-host=${safeParam(opts.host)}`);
				if (opts.path) parts.push(`obfs-uri=${safeParam(opts.path)}`);
			} else if (plugin === 'shadow-tls') {
				if (opts.password) parts.push(`shadow-tls-password=${quoteVal(opts.password)}`);
				if (opts.host) parts.push(`shadow-tls-sni=${safeParam(opts.host)}`);
				if (opts.version) parts.push(`shadow-tls-version=${Number(opts.version) || 3}`);
			}
			if (proxy['udp-over-tcp'] === true) parts.push('udp-over-tcp=true');
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'ssr':
		case 'shadowsocksr': {
			const method = safeParam(proxy.cipher || 'aes-256-cfb');
			const parts = [
				`${name} = ShadowsocksR`, server, String(port), method, quoteVal(proxy.password ?? ''),
				`protocol=${safeParam(proxy.protocol || 'origin')}`,
				`protocol-param=${safeParam(proxy['protocol-param'] || '')}`,
				`obfs=${safeParam(proxy.obfs || 'plain')}`,
				`obfs-param=${safeParam(proxy['obfs-param'] || '')}`,
				udpPart
			];
			return parts.join(', ');
		}
		case 'vmess': {
			const method = safeParam(proxy.cipher || 'auto');
			const parts = [`${name} = VMess`, server, String(port), method, quoteVal(proxy.uuid ?? '')];
			if (!appendTransportParams(parts, proxy)) return null;
			parts.push(`alterId=${Number(proxy.alterId) || 0}`);
			appendCommonTlsParams(parts, proxy, false);
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'vless': {
			const parts = [`${name} = VLESS`, server, String(port), quoteVal(proxy.uuid ?? '')];
			if (!appendTransportParams(parts, proxy)) return null;
			if (proxy.flow) parts.push(`flow=${safeParam(proxy.flow)}`);
			appendCommonTlsParams(parts, proxy, false);
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'trojan': {
			const parts = [`${name} = Trojan`, server, String(port), quoteVal(proxy.password ?? '')];
			if (!appendTransportParams(parts, proxy)) return null;
			appendCommonTlsParams(parts, proxy, true);
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'hysteria2': {
			const parts = [`${name} = Hysteria2`, server, String(port), quoteVal(proxy.password || proxy.auth || '')];
			const sni = safeParam(proxy.sni || proxy.servername || '');
			if (sni) parts.push(`sni=${sni}`);
			if (proxy['skip-cert-verify'] === true) parts.push('skip-cert-verify=true');
			if (proxy['obfs-password']) parts.push(`salamander-password=${safeParam(proxy['obfs-password'])}`);
			if (proxy.ports) parts.push(`server-ports=${quoteVal(String(proxy.ports).replace(/-/g, ':'))}`);
			if (proxy['hop-interval']) parts.push(`hop-interval=${Number(proxy['hop-interval'])}`);
			if (proxy.down) {
				const mbps = parseInt(String(proxy.down), 10);
				if (Number.isFinite(mbps) && mbps > 0) parts.push(`download-bandwidth=${mbps}`);
			}
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'snell': {
			const parts = [`${name} = Snell`, server, String(port), quoteVal(proxy.psk || ''), `version=${Number(proxy.version) || 4}`];
			if (proxy['obfs-opts']?.mode) {
				parts.push(`obfs=${safeParam(proxy['obfs-opts'].mode)}`);
				if (proxy['obfs-opts'].host) parts.push(`obfs-host=${safeParam(proxy['obfs-opts'].host)}`);
			}
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'anytls': {
			const parts = [`${name} = AnyTLS`, server, String(port), quoteVal(proxy.password || '')];
			const sni = safeParam(proxy.sni || proxy.servername || '');
			if (sni) parts.push(`sni=${sni}`);
			if (proxy['skip-cert-verify'] === true) parts.push('skip-cert-verify=true');
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'http':
		case 'https': {
			const proto = proxy.tls === true || type === 'https' ? 'https' : 'http';
			const parts = [`${name} = ${proto}`, server, String(port)];
			if (proxy.username || proxy.password) {
				parts.push(safeParam(proxy.username || ''), quoteVal(proxy.password || ''));
			}
			if (proto === 'https') {
				const sni = safeParam(proxy.sni || proxy.servername || '');
				if (sni) parts.push(`sni=${sni}`);
				if (proxy['skip-cert-verify'] === true) parts.push('skip-cert-verify=true');
			}
			return parts.join(', ');
		}
		case 'socks5':
		case 'socks': {
			const parts = [`${name} = socks5`, server, String(port)];
			if (proxy.username || proxy.password) {
				parts.push(safeParam(proxy.username || ''), quoteVal(proxy.password || ''));
			}
			if (proxy.tls === true) parts.push('over-tls=true');
			if (proxy['skip-cert-verify'] === true) parts.push('skip-cert-verify=true');
			parts.push(udpPart);
			return parts.join(', ');
		}
		case 'wireguard': {
			const parts = [`${name} = wireguard`, server, String(port)];
			if (proxy.ip) parts.push(`interface-ip=${safeParam(proxy.ip)}`);
			if (proxy.ipv6) parts.push(`interface-ipv6=${safeParam(proxy.ipv6)}`);
			if (proxy['private-key']) parts.push(`private-key=${quoteVal(proxy['private-key'])}`);
			if (proxy['public-key']) parts.push(`public-key=${quoteVal(proxy['public-key'])}`);
			if (proxy['pre-shared-key']) parts.push(`preshared-key=${quoteVal(proxy['pre-shared-key'])}`);
			if (proxy.mtu) parts.push(`mtu=${Number(proxy.mtu)}`);
			return parts.join(', ');
		}
		default:
			return null;
	}
}

function buildLoonGeneral(config) {
	const dns = config?.dns || {};
	const ipv6 = config?.ipv6 !== false && dns.ipv6 !== false;
	const plain = (dns['default-nameserver'] || []).filter(s => typeof s === 'string' && !s.includes('://'));
	const doh = (dns['direct-nameserver'] || dns.nameserver || []).filter(s => typeof s === 'string' && /^https:\/\//i.test(s));

	const lines = [
		`ipv6 = ${ipv6 ? 'true' : 'false'}`,
		`dns-server = ${['system', ...(plain.length ? plain : ['223.5.5.5', '1.12.12.12'])].join(', ')}`
	];
	if (doh.length) lines.push(`doh-server = ${[...new Set(doh)].join(', ')}`);
	lines.push(
		`proxy-test-url = ${TEST_URL}`,
		'skip-proxy = 192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, localhost, *.local',
		'bypass-tun = 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16'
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

export function toLoonConfig(name, config) {
	const proxies = Array.isArray(config?.proxies) ? config.proxies : [];
	const usedNodeNames = new Set();
	const proxyLines = [];
	const entries = [];
	const skipped = [];

	for (const proxy of proxies) {
		const rawName = String(proxy?.name ?? 'unknown');
		if (JUNK_PROXY_PATTERN.test(rawName)) {
			skipped.push(rawName);
			continue;
		}
		const safe = allocateUnique(cleanName(rawName, 'Node'), usedNodeNames);
		const line = toLoonProxyLine(proxy, safe);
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
		let loonType = 'select';
		if (rawType === 'url-test') loonType = 'url-test';
		else if (rawType === 'fallback') loonType = 'fallback';
		else if (rawType === 'load-balance') loonType = 'load-balance';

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
			loonType = 'select';
			members.push('DIRECT');
		}

		const parts = [`${gName} = ${loonType}`, ...members];
		if (loonType === 'url-test' || loonType === 'fallback' || loonType === 'load-balance') {
			parts.push(`url = ${group.url || TEST_URL}`);
			parts.push(`interval = ${Number(group.interval) || 300}`);
			if (loonType === 'url-test') parts.push(`tolerance = ${Number(group.tolerance) || 80}`);
		}
		if (group.icon && /^https?:\/\//i.test(group.icon) && !/\.svg(\?|$)/i.test(group.icon)) {
			parts.push(`img-url = ${safeParam(group.icon)}`);
		}
		groupLines.push(parts.join(', '));
	}

	const ruleProviders = config?.['rule-providers'] || {};
	const remoteRuleLines = [];
	const localRuleLines = [];
	const seenRemote = new Set();
	let finalPolicy = '';
	let privateDomainDone = false;
	let privateIpDone = false;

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
			const mappedSet = LOON_RULE_SETS[value];
			if (mappedSet === null) {
				if (value === 'private_domain' && !privateDomainDone) {
					privateDomainDone = true;
					localRuleLines.push('DOMAIN-SUFFIX,lan,DIRECT', 'DOMAIN-SUFFIX,local,DIRECT');
				} else if (value === 'private_ip' && !privateIpDone) {
					privateIpDone = true;
					for (const c of PRIVATE_CIDRS_V4) localRuleLines.push(`IP-CIDR,${c},DIRECT,no-resolve`);
					for (const c of PRIVATE_CIDRS_V6) localRuleLines.push(`IP-CIDR6,${c},DIRECT,no-resolve`);
				}
				continue;
			}
			if (!policy) continue;
			if (Array.isArray(mappedSet)) {
				for (const item of mappedSet) {
					const url = item.url || `${LOON_RULE_BASE}/${item.list}/${item.list}.list`;
					if (seenRemote.has(url)) continue;
					seenRemote.add(url);
					remoteRuleLines.push(`${url}, policy=${policy}, tag=${cleanName(item.tag || item.list, 'Rules')}, enabled=true`);
				}
				continue;
			}
			// 用户自定义覆写配置里的非 .mrs 规则集，直接透传 URL
			const customProvider = ruleProviders[value];
			if (customProvider?.url && !/\.mrs(\?|$)/i.test(customProvider.url) && !seenRemote.has(customProvider.url)) {
				seenRemote.add(customProvider.url);
				remoteRuleLines.push(`${customProvider.url}, policy=${policy}, tag=${cleanName(value, 'Rules')}, enabled=true`);
			}
			continue;
		}

		if (!policy || !value) continue;
		if (['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'GEOIP', 'IP-ASN'].includes(rtype)) {
			localRuleLines.push(`${rtype},${value},${policy}`);
		} else if (rtype === 'IP-CIDR' || rtype === 'IP-CIDR6') {
			localRuleLines.push(`${rtype},${value},${policy}${noResolve ? ',no-resolve' : ''}`);
		}
	}

	localRuleLines.push(`FINAL,${finalPolicy || groupMap.values().next().value || 'DIRECT'}`);

	const output = [
		`# Loon 配置：${cleanName(name, 'ClashSub')}`,
		'',
		'[General]',
		...buildLoonGeneral(config),
		'',
		'[Proxy]',
		...proxyLines,
		'',
		'[Proxy Group]',
		...groupLines,
		'',
		'[Remote Rule]',
		...(remoteRuleLines.length ? remoteRuleLines : ['# 无远程规则集']),
		'',
		'[Rule]',
		...localRuleLines,
		''
	].join('\n');

	return {
		text: output,
		skipped,
		proxyCount: proxyLines.length
	};
}
