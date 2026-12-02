import { parse as parseYaml } from 'yaml';
import {
	detectSoftwareFormat,
	getFormatLabel,
	normalizeFormatName,
	parseIniSections,
	splitCsvRespectQuotes,
	tryParseJsonLoose,
	unquote
} from './detect.js';

const MAX_OVERRIDE_BYTES = 2 * 1024 * 1024;
const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS']);

function utf8ByteLength(text) {
	return new TextEncoder().encode(String(text || '')).byteLength;
}

function isPlainObject(value) {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMergeObjects(base, override) {
	const result = structuredClone(base);
	for (const [key, value] of Object.entries(override || {})) {
		if (value === undefined) continue;
		if (isPlainObject(value) && isPlainObject(result[key])) {
			result[key] = deepMergeObjects(result[key], value);
		} else {
			result[key] = structuredClone(value);
		}
	}
	return result;
}

function sanitizeProviderKey(raw, used) {
	let key = String(raw || '')
		.replace(/^https?:\/\//i, '')
		.replace(/[^a-zA-Z0-9_-]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 48);
	if (!key) key = 'ruleset';
	let candidate = key;
	let i = 2;
	while (used.has(candidate)) {
		candidate = `${key}_${i++}`;
	}
	used.add(candidate);
	return candidate;
}

function inferProviderFormatAndBehavior(url, defaultBehavior = 'classical') {
	const lower = String(url || '').toLowerCase();
	let format = 'text';
	if (/\.mrs(\?|$)/.test(lower)) format = 'mrs';
	else if (/\.(ya?ml)(\?|$)/.test(lower)) format = 'yaml';

	let behavior = defaultBehavior;
	if (/geoip|ipcidr|ip_list|chinaip/i.test(lower)) behavior = 'ipcidr';
	else if (/geosite|domain/i.test(lower) && !/classical/i.test(lower)) behavior = 'domain';
	return { format, behavior };
}

function normalizePolicyTarget(raw) {
	const s = String(raw || '').trim();
	if (!s) return '';
	const upper = s.toUpperCase();
	if (upper === 'DIRECT' || upper === 'PASS') return 'DIRECT';
	if (upper === 'REJECT' || upper === 'REJECT-TINYGIF' || upper === 'REJECT-NO-DROP' || upper === 'REJECT-IMG') return 'REJECT';
	if (upper === 'REJECT-DROP') return 'REJECT-DROP';
	return s;
}

function normalizeGroupObject(group) {
	if (!isPlainObject(group) || !group.name) return null;
	const next = structuredClone(group);
	next.name = String(next.name).trim();
	if (!next.name) return null;
	next.type = String(next.type || 'select').trim().toLowerCase();
	if (next['include-all']) {
		delete next['include-all'];
		next['include-all-proxies'] = true;
	}
	delete next['include-all-providers'];
	delete next.use;
	delete next['use-url'];
	if (Array.isArray(next.proxies)) {
		next.proxies = next.proxies.map(p => String(p).trim()).filter(Boolean);
		if (next.proxies.length === 0) delete next.proxies;
	}
	return next;
}

// 剥离配置中的具体节点，确保动态集合节点不会被覆写模板写死
function stripStaticNodesFromCanonical(config) {
	const cleaned = structuredClone(config);
	delete cleaned.proxies;
	delete cleaned['proxy-providers'];
	delete cleaned.name;
	delete cleaned.desc;
	delete cleaned.tiles;
	delete cleaned['script-providers'];
	if (Array.isArray(cleaned['proxy-groups'])) {
		cleaned['proxy-groups'] = cleaned['proxy-groups'].map(normalizeGroupObject).filter(Boolean);
	}
	return cleaned;
}

/* ------------------------ 1. Mihomo / Stash YAML 覆写 ----------------------- */

function extractStashDirectives(rawText) {
	const directives = {};
	for (const line of String(rawText || '').split(/\r?\n/)) {
		const m = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*.*#!(replace|append)\b/i);
		if (m) directives[m[1]] = m[2].toLowerCase();
	}
	return directives;
}

function parseYamlOverride(raw, format, defaultTemplate) {
	const warnings = [];
	let parsed;
	try {
		parsed = parseYaml(raw, { maxAliasCount: 50, uniqueKeys: false });
	} catch (error) {
		throw new Error(`YAML 语法解析失败: ${error.message}`);
	}
	if (!isPlainObject(parsed)) {
		throw new Error('YAML 覆写配置顶层必须为对象结构');
	}

	const hasProxies = Array.isArray(parsed.proxies) && parsed.proxies.length > 0;
	if (hasProxies) {
		warnings.push(`已自动忽略源配置中的 ${parsed.proxies.length} 个静态 proxies 节点（将动态使用各集合内的节点）`);
	}
	if (parsed['proxy-providers']) {
		warnings.push('已忽略源配置中的 proxy-providers（节点由当前系统集合统一提供）');
	}

	// 判断是完整配置还是局部覆写（Stash .stoverride 或只覆盖 dns/rules 的片段）
	const isFullConfig = Array.isArray(parsed['proxy-groups']) && parsed['proxy-groups'].length > 0 && Array.isArray(parsed.rules) && parsed.rules.length > 0;
	const directives = format === 'stash' ? extractStashDirectives(raw) : {};
	const staticProxyNames = new Set((Array.isArray(parsed.proxies) ? parsed.proxies : []).map(p => String(p?.name || '').trim()).filter(Boolean));

	const stripped = stripStaticNodesFromCanonical(parsed);

	// 如果源配置有静态 proxies，清理 proxy-groups 中对这些静态节点名的死引用，并改为 include-all-proxies
	if (staticProxyNames.size > 0 && Array.isArray(stripped['proxy-groups'])) {
		const groupNames = new Set(stripped['proxy-groups'].map(g => g.name));
		for (const group of stripped['proxy-groups']) {
			if (!Array.isArray(group.proxies)) continue;
			const kept = [];
			let removedStatic = false;
			for (const member of group.proxies) {
				if (BUILTIN_POLICIES.has(member.toUpperCase()) || groupNames.has(member)) {
					kept.push(member);
				} else if (staticProxyNames.has(member)) {
					removedStatic = true;
				} else {
					kept.push(member);
				}
			}
			if (removedStatic) {
				group['include-all-proxies'] = true;
				if (kept.length > 0) group.proxies = kept;
				else delete group.proxies;
			}
		}
	}

	// 规范 Stash 的 domain-text / ipcidr-text behavior
	if (isPlainObject(stripped['rule-providers'])) {
		for (const provider of Object.values(stripped['rule-providers'])) {
			if (!isPlainObject(provider)) continue;
			if (provider.behavior === 'domain-text') {
				provider.behavior = 'domain';
				provider.format = provider.format || 'text';
			} else if (provider.behavior === 'ipcidr-text') {
				provider.behavior = 'ipcidr';
				provider.format = provider.format || 'text';
			}
		}
	}

	if (isFullConfig) {
		return { canonicalConfig: stripped, warnings };
	}

	// 局部覆写：基于 defaultTemplate 合并
	const merged = structuredClone(defaultTemplate);
	for (const [key, value] of Object.entries(stripped)) {
		if (value === undefined) continue;
		const mode = directives[key];
		if (Array.isArray(value) && Array.isArray(merged[key])) {
			if (mode === 'replace' || key === 'proxy-groups') {
				merged[key] = structuredClone(value);
			} else if (mode === 'append') {
				merged[key] = [...merged[key], ...structuredClone(value)];
			} else {
				// Stash 覆写默认前置插入数组
				merged[key] = [...structuredClone(value), ...merged[key]];
			}
		} else if (isPlainObject(value) && isPlainObject(merged[key])) {
			merged[key] = mode === 'replace' ? structuredClone(value) : deepMergeObjects(merged[key], value);
		} else {
			merged[key] = structuredClone(value);
		}
	}

	if (!isFullConfig) {
		warnings.push('检测到局部覆写配置，未指定的段落已自动继承内置默认配置');
	}
	return { canonicalConfig: merged, warnings };
}

/* ----------------------------- 2. sing-box JSON ----------------------------- */

function parseDurationSeconds(value, fallback = 300) {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	const m = String(value || '').trim().match(/^(\d+)(s|m|h)?$/i);
	if (!m) return fallback;
	const num = Number(m[1]);
	const unit = (m[2] || 's').toLowerCase();
	if (unit === 'h') return num * 3600;
	if (unit === 'm') return num * 60;
	return num;
}

function srsUrlToMihomoRuleProvider(url) {
	const raw = String(url || '').trim();
	const srsMatch = raw.match(/meta-rules-dat[^]*?\/geo\/(geosite|geoip)\/([^/]+?)\.srs(?:\?|$)/i);
	if (srsMatch) {
		const kind = srsMatch[1];
		const name = srsMatch[2];
		return {
			type: 'http',
			interval: 86400,
			behavior: kind === 'geoip' ? 'ipcidr' : 'domain',
			format: 'mrs',
			url: `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/${kind}/${name}.mrs`,
			path: `./ruleset/${kind}_${name}.mrs`
		};
	}
	const { format, behavior } = inferProviderFormatAndBehavior(raw, 'classical');
	return {
		type: 'http',
		interval: 86400,
		behavior,
		format,
		url: raw
	};
}

function parseSingBoxOverride(raw, defaultTemplate) {
	const warnings = [];
	const parsed = tryParseJsonLoose(raw);
	if (!isPlainObject(parsed)) {
		throw new Error('sing-box 配置必须为有效的 JSON 对象');
	}

	const outbounds = Array.isArray(parsed.outbounds) ? parsed.outbounds : [];
	const groupTypes = new Set(['selector', 'urltest']);
	const nonNodeTypes = new Set(['direct', 'block', 'dns', 'selector', 'urltest', 'bridge']);
	const staticNodeTags = new Set(
		outbounds.filter(o => o && !nonNodeTypes.has(String(o.type || '').toLowerCase())).map(o => String(o.tag || '').trim()).filter(Boolean)
	);
	if (staticNodeTags.size > 0) {
		warnings.push(`已忽略 sing-box 配置中的 ${staticNodeTags.size} 个静态代理出站，将动态使用集合节点`);
	}

	const groupOutbounds = outbounds.filter(o => o && groupTypes.has(String(o.type || '').toLowerCase()) && o.tag);
	const groupTagSet = new Set(groupOutbounds.map(o => String(o.tag).trim()));
	const directTags = new Set(outbounds.filter(o => o && String(o.type || '').toLowerCase() === 'direct').map(o => String(o.tag).trim()));
	const blockTags = new Set(outbounds.filter(o => o && String(o.type || '').toLowerCase() === 'block').map(o => String(o.tag).trim()));

	const mapOutboundTarget = tag => {
		const t = String(tag || '').trim();
		if (!t) return '';
		if (directTags.has(t) || t.toUpperCase() === 'DIRECT') return 'DIRECT';
		if (blockTags.has(t) || t.toUpperCase() === 'REJECT') return 'REJECT';
		return t;
	};

	const proxyGroups = [];
	for (const ob of groupOutbounds) {
		const name = String(ob.tag).trim();
		const isUrlTest = String(ob.type).toLowerCase() === 'urltest';
		const group = {
			name,
			type: isUrlTest ? 'url-test' : 'select'
		};
		if (isUrlTest) {
			group.url = ob.url || 'https://www.gstatic.com/generate_204';
			group.interval = parseDurationSeconds(ob.interval, 300);
			if (Number.isFinite(Number(ob.tolerance))) group.tolerance = Number(ob.tolerance);
		}
		const members = [];
		let referencedStaticNodes = false;
		for (const member of Array.isArray(ob.outbounds) ? ob.outbounds : []) {
			const mapped = mapOutboundTarget(member);
			if (!mapped) continue;
			if (staticNodeTags.has(member)) {
				referencedStaticNodes = true;
			} else if (groupTagSet.has(mapped) || BUILTIN_POLICIES.has(mapped)) {
				members.push(mapped);
			}
		}
		if (referencedStaticNodes || members.length === 0) {
			group['include-all-proxies'] = true;
		}
		if (members.length > 0) group.proxies = [...new Set(members)];
		proxyGroups.push(group);
	}

	// 转换 rule_set
	const ruleProviders = {};
	const usedProviderKeys = new Set();
	const ruleSetTagMap = new Map();
	for (const rs of Array.isArray(parsed.route?.rule_set) ? parsed.route.rule_set : []) {
		if (!isPlainObject(rs) || !rs.tag) continue;
		if (rs.type === 'remote' && rs.url) {
			const key = sanitizeProviderKey(rs.tag, usedProviderKeys);
			ruleProviders[key] = srsUrlToMihomoRuleProvider(rs.url);
			ruleSetTagMap.set(rs.tag, key);
		} else {
			warnings.push(`sing-box 本地/内联规则集 "${rs.tag}" 无法跨客户端迁移，已跳过`);
		}
	}

	// 转换 route.rules
	const rules = [];
	for (const rule of Array.isArray(parsed.route?.rules) ? parsed.route.rules : []) {
		if (!isPlainObject(rule)) continue;
		const policy = rule.action === 'reject'
			? 'REJECT'
			: (rule.action === 'hijack-dns' || rule.action === 'sniff' || rule.protocol === 'dns'
				? ''
				: mapOutboundTarget(rule.outbound));
		if (!policy) continue;

		const asArr = v => (Array.isArray(v) ? v : (v !== undefined ? [v] : []));
		for (const d of asArr(rule.domain)) rules.push(`DOMAIN,${d},${policy}`);
		for (const ds of asArr(rule.domain_suffix)) rules.push(`DOMAIN-SUFFIX,${ds},${policy}`);
		for (const dk of asArr(rule.domain_keyword)) rules.push(`DOMAIN-KEYWORD,${dk},${policy}`);
		for (const dr of asArr(rule.domain_regex)) rules.push(`DOMAIN-REGEX,${dr},${policy}`);
		for (const cidr of asArr(rule.ip_cidr)) {
			const ruleType = String(cidr).includes(':') ? 'IP-CIDR6' : 'IP-CIDR';
			rules.push(`${ruleType},${cidr},${policy},no-resolve`);
		}
		for (const scidr of asArr(rule.source_ip_cidr)) rules.push(`SRC-IP-CIDR,${scidr},${policy}`);
		for (const port of asArr(rule.port)) rules.push(`DST-PORT,${port},${policy}`);
		for (const sp of asArr(rule.source_port)) rules.push(`SRC-PORT,${sp},${policy}`);
		for (const proc of asArr(rule.process_name)) rules.push(`PROCESS-NAME,${proc},${policy}`);
		for (const rsTag of asArr(rule.rule_set)) {
			const mappedKey = ruleSetTagMap.get(rsTag) || rsTag;
			if (ruleProviders[mappedKey]) {
				const isIp = ruleProviders[mappedKey].behavior === 'ipcidr';
				rules.push(`RULE-SET,${mappedKey},${policy}${isIp ? ',no-resolve' : ''}`);
			}
		}
	}

	const finalPolicy = mapOutboundTarget(parsed.route?.final) || proxyGroups[0]?.name || 'DIRECT';
	if (rules.length > 0 || parsed.route?.final) {
		rules.push(`MATCH,${finalPolicy}`);
	}

	// DNS 提取
	const dns = structuredClone(defaultTemplate.dns);
	if (Array.isArray(parsed.dns?.servers) && parsed.dns.servers.length > 0) {
		const remoteDns = [];
		const directDns = [];
		for (const srv of parsed.dns.servers) {
			const addr = String(srv?.address || srv?.server || '').trim();
			if (!addr || addr === 'rcode://refused' || addr === 'fakeip') continue;
			if (directTags.has(srv.detour) || String(srv.detour || '').toUpperCase() === 'DIRECT') {
				directDns.push(addr);
			} else {
				remoteDns.push(addr);
			}
		}
		if (remoteDns.length) dns.nameserver = [...new Set(remoteDns)];
		if (directDns.length) dns['direct-nameserver'] = [...new Set(directDns)];
	}

	const canonicalConfig = {
		...structuredClone(defaultTemplate),
		dns,
		'proxy-groups': proxyGroups.length ? proxyGroups : structuredClone(defaultTemplate['proxy-groups']),
		'rule-providers': Object.keys(ruleProviders).length ? ruleProviders : (rules.length ? {} : structuredClone(defaultTemplate['rule-providers'])),
		rules: rules.length ? rules : structuredClone(defaultTemplate.rules)
	};

	if (proxyGroups.length === 0) warnings.push('sing-box 配置未包含 selector/urltest 策略组，已保留默认策略组');
	if (rules.length === 0) warnings.push('sing-box 配置未包含可映射的路由规则，已保留默认规则');

	return { canonicalConfig, warnings };
}

/* ----------------------------- 3. Quantumult X ------------------------------ */

function parseQxOverride(raw, defaultTemplate) {
	const warnings = [];
	const sections = parseIniSections(raw);
	const cleanLines = name => (sections.get(name) || []).filter(l => l && !l.startsWith('#') && !l.startsWith(';') && !l.startsWith('//'));

	const policyLines = cleanLines('policy');
	const filterRemoteLines = cleanLines('filter_remote');
	const filterLocalLines = cleanLines('filter_local');
	const dnsLines = cleanLines('dns');
	const generalLines = cleanLines('general');

	if (cleanLines('server_local').length > 0) {
		warnings.push('已忽略 QX [server_local] 中的静态节点，将动态使用集合节点');
	}
	for (const ignored of ['rewrite_local', 'rewrite_remote', 'task_local', 'mitm', 'http_backend']) {
		if (cleanLines(ignored).length > 0) {
			warnings.push(`QX [${ignored}] 段落无法跨客户端转换，已忽略`);
		}
	}

	// 解析 [policy]
	const proxyGroups = [];
	for (const line of policyLines) {
		const eqIdx = line.indexOf('=');
		if (eqIdx <= 0) continue;
		const qxType = line.slice(0, eqIdx).trim().toLowerCase();
		const tokens = splitCsvRespectQuotes(line.slice(eqIdx + 1));
		if (tokens.length === 0) continue;

		const name = tokens[0].trim();
		if (!name) continue;
		let type = 'select';
		if (qxType === 'url-latency-benchmark') type = 'url-test';
		else if (qxType === 'available') type = 'fallback';
		else if (qxType === 'round-robin') type = 'load-balance';

		const group = { name, type };
		const members = [];
		let hasRegex = false;
		for (const token of tokens.slice(1)) {
			const idx = token.indexOf('=');
			if (idx > 0 && /^[a-zA-Z0-9_-]+$/.test(token.slice(0, idx).trim())) {
				const k = token.slice(0, idx).trim().toLowerCase();
				const v = unquote(token.slice(idx + 1).trim());
				if (k === 'img-url' && v) group.icon = v;
				else if (k === 'server-tag-regex' && v) {
					group['include-all-proxies'] = true;
					if (v !== '.+') group.filter = v;
					hasRegex = true;
				} else if (k === 'resource-tag-regex') {
					group['include-all-proxies'] = true;
					hasRegex = true;
				} else if (k === 'check-interval') {
					const num = Number(v);
					if (Number.isFinite(num) && num > 0) group.interval = num;
				} else if (k === 'tolerance') {
					const num = Number(v);
					if (Number.isFinite(num) && num >= 0) group.tolerance = num;
				}
			} else if (token.trim()) {
				const mapped = normalizePolicyTarget(token);
				if (mapped && mapped.toUpperCase() !== 'PROXY') members.push(mapped);
			}
		}

		if (type === 'url-test' || type === 'fallback' || type === 'load-balance') {
			group.url = 'https://www.gstatic.com/generate_204';
			group.interval = group.interval || 300;
		}
		if (members.length > 0) group.proxies = [...new Set(members)];
		if (!hasRegex && members.length === 0) {
			group['include-all-proxies'] = true;
		}
		proxyGroups.push(group);
	}

	// 清理 [policy] 中对本地节点名的引用
	const groupNames = new Set(proxyGroups.map(g => g.name));
	for (const group of proxyGroups) {
		if (!Array.isArray(group.proxies)) continue;
		const kept = [];
		let droppedNode = false;
		for (const m of group.proxies) {
			if (BUILTIN_POLICIES.has(m) || groupNames.has(m)) kept.push(m);
			else droppedNode = true;
		}
		if (droppedNode) {
			group['include-all-proxies'] = true;
			if (kept.length) group.proxies = kept;
			else delete group.proxies;
		}
	}

	// 解析 [filter_remote] -> rule-providers + RULE-SET
	const ruleProviders = {};
	const usedKeys = new Set();
	const remoteRules = [];
	for (const line of filterRemoteLines) {
		const tokens = splitCsvRespectQuotes(line);
		const url = tokens[0]?.trim();
		if (!url || !/^https?:\/\//i.test(url)) continue;
		const kv = {};
		for (const token of tokens.slice(1)) {
			const idx = token.indexOf('=');
			if (idx > 0) kv[token.slice(0, idx).trim().toLowerCase()] = unquote(token.slice(idx + 1).trim());
		}
		if (kv.enabled === 'false') continue;
		const policy = normalizePolicyTarget(kv['force-policy'] || 'DIRECT');
		const key = sanitizeProviderKey(kv.tag || url, usedKeys);
		const { format, behavior } = inferProviderFormatAndBehavior(url, 'classical');
		ruleProviders[key] = {
			type: 'http',
			interval: Number(kv['update-interval']) || 86400,
			behavior,
			format,
			url
		};
		remoteRules.push(`RULE-SET,${key},${policy}`);
	}

	// 解析 [filter_local]
	const localRules = [];
	let finalRule = '';
	for (const line of filterLocalLines) {
		const parts = splitCsvRespectQuotes(line);
		const rtype = (parts[0] || '').toLowerCase();
		if (rtype === 'final') {
			finalRule = `MATCH,${normalizePolicyTarget(parts[1] || proxyGroups[0]?.name || 'DIRECT')}`;
			continue;
		}
		const val = parts[1];
		const policy = normalizePolicyTarget(parts[2]);
		const noResolve = parts.some(p => p.toLowerCase() === 'no-resolve');
		if (!val || !policy) continue;

		switch (rtype) {
			case 'host':
				localRules.push(`DOMAIN,${val},${policy}`);
				break;
			case 'host-suffix':
				localRules.push(`DOMAIN-SUFFIX,${val},${policy}`);
				break;
			case 'host-keyword':
				localRules.push(`DOMAIN-KEYWORD,${val},${policy}`);
				break;
			case 'ip-cidr':
				localRules.push(`IP-CIDR,${val},${policy}${noResolve ? ',no-resolve' : ''}`);
				break;
			case 'ip6-cidr':
				localRules.push(`IP-CIDR6,${val},${policy}${noResolve ? ',no-resolve' : ''}`);
				break;
			case 'geoip':
				localRules.push(`GEOIP,${val.toUpperCase()},${policy}`);
				break;
			case 'ip-asn':
				localRules.push(`IP-ASN,${val},${policy}${noResolve ? ',no-resolve' : ''}`);
				break;
			default:
				break;
		}
	}

	const rules = [...remoteRules, ...localRules];
	if (finalRule) rules.push(finalRule);
	else if (rules.length > 0) rules.push(`MATCH,${proxyGroups[0]?.name || 'DIRECT'}`);

	// 解析 [dns]
	const dns = structuredClone(defaultTemplate.dns);
	let ipv6 = defaultTemplate.ipv6;
	const dohServers = [];
	const plainServers = [];
	for (const line of dnsLines) {
		if (line.toLowerCase() === 'no-ipv6') {
			ipv6 = false;
			dns.ipv6 = false;
			continue;
		}
		const mDoh = line.match(/^doh-server\s*=\s*(.+)$/i);
		if (mDoh && !mDoh[1].trim().startsWith('/')) {
			for (const s of mDoh[1].split(',').map(x => x.trim()).filter(Boolean)) dohServers.push(s);
			continue;
		}
		const mSrv = line.match(/^server\s*=\s*(.+)$/i);
		if (mSrv && !mSrv[1].trim().startsWith('/')) {
			for (const s of mSrv[1].split(',').map(x => x.trim()).filter(Boolean)) plainServers.push(s);
		}
	}
	if (dohServers.length) dns['direct-nameserver'] = [...new Set(dohServers)];
	if (plainServers.length) dns['default-nameserver'] = [...new Set(plainServers)];
	for (const line of generalLines) {
		const m = line.match(/^dns_exclusion_list\s*=\s*(.+)$/i);
		if (m) {
			const items = m[1].split(',').map(s => s.trim()).filter(Boolean);
			if (items.length) dns['fake-ip-filter'] = [...new Set([...(dns['fake-ip-filter'] || []), ...items])];
		}
	}

	const canonicalConfig = {
		...structuredClone(defaultTemplate),
		ipv6,
		dns,
		'proxy-groups': proxyGroups.length ? proxyGroups : structuredClone(defaultTemplate['proxy-groups']),
		'rule-providers': Object.keys(ruleProviders).length ? ruleProviders : (rules.length ? {} : structuredClone(defaultTemplate['rule-providers'])),
		rules: rules.length ? rules : structuredClone(defaultTemplate.rules)
	};

	if (proxyGroups.length === 0) warnings.push('QX 配置未包含 [policy] 段落，已保留默认策略组');
	if (rules.length === 0) warnings.push('QX 配置未包含 [filter_local]/[filter_remote] 规则，已保留默认规则');

	return { canonicalConfig, warnings };
}

/* --------------------- 4. Loon / Surge / Shadowrocket INI -------------------- */

function parseIniStyleOverride(raw, format, defaultTemplate) {
	const warnings = [];
	const sections = parseIniSections(raw);
	const cleanLines = name => (sections.get(name) || []).filter(l => l && !l.startsWith('#') && !l.startsWith(';') && !l.startsWith('//'));

	const generalLines = cleanLines('general');
	const proxyLines = cleanLines('proxy');
	const groupLines = cleanLines('proxy group');
	const ruleLines = cleanLines('rule');
	const remoteRuleLines = cleanLines('remote rule');
	const remoteFilterLines = cleanLines('remote filter');

	if (proxyLines.length > 0) {
		warnings.push(`已忽略源配置 [Proxy] 中的 ${proxyLines.length} 个静态节点，将动态使用集合节点`);
	}
	for (const ignored of ['script', 'mitm', 'url rewrite', 'header rewrite', 'body rewrite', 'rewrite', 'module', 'plugin']) {
		if (cleanLines(ignored).length > 0) {
			warnings.push(`${getFormatLabel(format)} [${ignored}] 段落无法跨客户端转换，已忽略`);
		}
	}

	// Loon [Remote Filter] 名 -> 正则映射
	const filterMap = new Map();
	for (const line of remoteFilterLines) {
		const eqIdx = line.indexOf('=');
		if (eqIdx <= 0) continue;
		const filterName = line.slice(0, eqIdx).trim();
		const tokens = splitCsvRespectQuotes(line.slice(eqIdx + 1));
		// Loon: FilterName = NameRegex, FilterKey = "HK|香港" 或直接正则
		const kv = {};
		for (const t of tokens) {
			const idx = t.indexOf('=');
			if (idx > 0) kv[t.slice(0, idx).trim().toLowerCase()] = unquote(t.slice(idx + 1).trim());
		}
		const pattern = kv.filterkey || kv.regex || (tokens[1] && !tokens[1].includes('=') ? unquote(tokens[1]) : '');
		if (filterName && pattern) filterMap.set(filterName, pattern);
	}

	// 解析 [Proxy Group]
	const proxyGroups = [];
	for (const line of groupLines) {
		const eqIdx = line.indexOf('=');
		if (eqIdx <= 0) continue;
		const name = line.slice(0, eqIdx).trim();
		const tokens = splitCsvRespectQuotes(line.slice(eqIdx + 1));
		if (!name || tokens.length === 0) continue;

		const rawType = tokens[0].trim().toLowerCase();
		let type = 'select';
		if (rawType === 'url-test' || rawType === 'smart') type = 'url-test';
		else if (rawType === 'fallback') type = 'fallback';
		else if (rawType === 'load-balance' || rawType === 'random') type = 'load-balance';

		const group = { name, type };
		const members = [];
		for (const token of tokens.slice(1)) {
			const idx = token.indexOf('=');
			if (idx > 0 && /^[a-zA-Z0-9_-]+$/.test(token.slice(0, idx).trim())) {
				const k = token.slice(0, idx).trim().toLowerCase();
				const v = unquote(token.slice(idx + 1).trim());
				if (k === 'url' && v) group.url = v;
				else if (k === 'interval') {
					const num = Number(v);
					if (Number.isFinite(num) && num > 0) group.interval = num;
				} else if (k === 'tolerance') {
					const num = Number(v);
					if (Number.isFinite(num) && num >= 0) group.tolerance = num;
				} else if (k === 'img-url' && v) {
					group.icon = v;
				} else if (k === 'include-all-proxies' && v.toLowerCase() === 'true') {
					group['include-all-proxies'] = true;
				} else if ((k === 'policy-regex-filter' || k === 'filter') && v) {
					group['include-all-proxies'] = true;
					group.filter = v;
				}
			} else if (token.trim()) {
				const memberName = unquote(token.trim());
				if (filterMap.has(memberName)) {
					group['include-all-proxies'] = true;
					group.filter = group.filter ? `${group.filter}|${filterMap.get(memberName)}` : filterMap.get(memberName);
				} else {
					const mapped = normalizePolicyTarget(memberName);
					if (mapped) members.push(mapped);
				}
			}
		}

		if (type === 'url-test' || type === 'fallback' || type === 'load-balance') {
			group.url = group.url || 'https://www.gstatic.com/generate_204';
			group.interval = group.interval || 300;
		}
		if (members.length > 0) group.proxies = [...new Set(members)];
		if (!group['include-all-proxies'] && members.length === 0) {
			group['include-all-proxies'] = true;
		}
		proxyGroups.push(group);
	}

	// 剔除 [Proxy Group] 中对静态节点名的死引用，并自动开启 include-all-proxies
	const groupNames = new Set(proxyGroups.map(g => g.name));
	const staticProxyNames = new Set(
		proxyLines.map(l => l.split('=')[0]?.trim()).filter(Boolean)
	);
	for (const group of proxyGroups) {
		if (!Array.isArray(group.proxies)) continue;
		const kept = [];
		let removedStatic = false;
		for (const m of group.proxies) {
			if (BUILTIN_POLICIES.has(m) || groupNames.has(m)) {
				kept.push(m);
			} else if (staticProxyNames.has(m) || !groupNames.has(m)) {
				removedStatic = true;
			}
		}
		if (removedStatic) {
			group['include-all-proxies'] = true;
			if (kept.length) group.proxies = kept;
			else delete group.proxies;
		}
	}

	// 解析 Loon [Remote Rule] 与 Surge/Shadowrocket [Rule] 中的 RULE-SET
	const ruleProviders = {};
	const usedKeys = new Set();
	const rules = [];

	for (const line of remoteRuleLines) {
		const tokens = splitCsvRespectQuotes(line);
		const url = tokens[0]?.trim();
		if (!url || !/^https?:\/\//i.test(url)) continue;
		const kv = {};
		for (const t of tokens.slice(1)) {
			const idx = t.indexOf('=');
			if (idx > 0) kv[t.slice(0, idx).trim().toLowerCase()] = unquote(t.slice(idx + 1).trim());
		}
		if (kv.enabled === 'false') continue;
		const policy = normalizePolicyTarget(kv.policy || 'DIRECT');
		const key = sanitizeProviderKey(kv.tag || url, usedKeys);
		const { format: fmt, behavior } = inferProviderFormatAndBehavior(url, 'classical');
		ruleProviders[key] = { type: 'http', interval: 86400, behavior, format: fmt, url };
		rules.push(`RULE-SET,${key},${policy}`);
	}

	let finalRule = '';
	for (const line of ruleLines) {
		const parts = splitCsvRespectQuotes(line);
		const rtype = (parts[0] || '').toUpperCase();
		if (!rtype) continue;

		if (rtype === 'FINAL' || rtype === 'MATCH') {
			const targetPolicy = normalizePolicyTarget(parts[1] || proxyGroups[0]?.name || 'DIRECT');
			finalRule = `MATCH,${targetPolicy}`;
			continue;
		}

		if (rtype === 'RULE-SET' || rtype === 'DOMAIN-SET') {
			const urlOrName = parts[1];
			const policy = normalizePolicyTarget(parts[2] || 'DIRECT');
			const noResolve = parts.some(p => p.toLowerCase() === 'no-resolve');
			if (!urlOrName || !policy) continue;
			if (/^https?:\/\//i.test(urlOrName)) {
				const key = sanitizeProviderKey(urlOrName.split('/').pop()?.replace(/\.[^.]+$/, '') || 'ruleset', usedKeys);
				const { format: fmt, behavior } = inferProviderFormatAndBehavior(urlOrName, rtype === 'DOMAIN-SET' ? 'domain' : 'classical');
				ruleProviders[key] = { type: 'http', interval: 86400, behavior, format: fmt, url: urlOrName };
				rules.push(`RULE-SET,${key},${policy}${noResolve ? ',no-resolve' : ''}`);
			} else if (urlOrName.toUpperCase() === 'LAN') {
				rules.push(`IP-CIDR,192.168.0.0/16,${policy},no-resolve`);
				rules.push(`IP-CIDR,10.0.0.0/8,${policy},no-resolve`);
				rules.push(`IP-CIDR,172.16.0.0/12,${policy},no-resolve`);
			}
			continue;
		}

		const supportedTypes = new Set(['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN-REGEX', 'IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR', 'GEOIP', 'IP-ASN', 'PROCESS-NAME', 'DST-PORT', 'SRC-PORT']);
		if (!supportedTypes.has(rtype)) continue;
		const val = parts[1];
		const policy = normalizePolicyTarget(parts[2]);
		const noResolve = parts.some(p => p.toLowerCase() === 'no-resolve');
		if (!val || !policy) continue;
		rules.push(`${rtype},${val},${policy}${noResolve ? ',no-resolve' : ''}`);
	}

	if (finalRule) rules.push(finalRule);
	else if (rules.length > 0) rules.push(`MATCH,${proxyGroups[0]?.name || 'DIRECT'}`);

	// 解析 [General] 中的 ipv6 / dns
	const dns = structuredClone(defaultTemplate.dns);
	let ipv6 = defaultTemplate.ipv6;
	for (const line of generalLines) {
		const eqIdx = line.indexOf('=');
		if (eqIdx <= 0) continue;
		const k = line.slice(0, eqIdx).trim().toLowerCase();
		const v = line.slice(eqIdx + 1).trim();
		if (k === 'ipv6') {
			ipv6 = v.toLowerCase() === 'true';
			dns.ipv6 = ipv6;
		} else if (k === 'dns-server') {
			const list = v.split(',').map(s => s.trim()).filter(s => s && s !== 'system');
			if (list.length) dns['default-nameserver'] = list;
		} else if (k === 'doh-server' || k === 'encrypted-dns-server') {
			const list = v.split(',').map(s => s.trim()).filter(s => /^https?:\/\//i.test(s));
			if (list.length) dns['direct-nameserver'] = list;
		}
	}

	const canonicalConfig = {
		...structuredClone(defaultTemplate),
		ipv6,
		dns,
		'proxy-groups': proxyGroups.length ? proxyGroups : structuredClone(defaultTemplate['proxy-groups']),
		'rule-providers': Object.keys(ruleProviders).length ? ruleProviders : (rules.length ? {} : structuredClone(defaultTemplate['rule-providers'])),
		rules: rules.length ? rules : structuredClone(defaultTemplate.rules)
	};

	if (proxyGroups.length === 0) warnings.push(`${getFormatLabel(format)} 配置未包含 [Proxy Group]，已保留默认策略组`);
	if (rules.length === 0) warnings.push(`${getFormatLabel(format)} 配置未包含 [Rule]，已保留默认规则`);

	return { canonicalConfig, warnings };
}

/**
 * 识别用户上传/编辑的覆写配置所属软件格式，并转换为规范 Mihomo 模板配置（Canonical IR）。
 */
export function parseOverrideConfig(rawContent, options = {}) {
	const { filename = '', formatHint = '', defaultTemplate } = options;
	if (!defaultTemplate || typeof defaultTemplate !== 'object') {
		throw new Error('缺少默认配置模板');
	}
	if (typeof rawContent !== 'string' || !rawContent.trim()) {
		throw new Error('覆写配置内容不能为空');
	}
	if (utf8ByteLength(rawContent) > MAX_OVERRIDE_BYTES) {
		throw new Error(`覆写配置超过 ${Math.floor(MAX_OVERRIDE_BYTES / (1024 * 1024))} MiB 限制`);
	}

	const detectedFormat = normalizeFormatName(formatHint) || detectSoftwareFormat(rawContent, { filename });
	if (!detectedFormat || detectedFormat === 'unknown') {
		throw new Error('无法识别配置文件格式，支持 Mihomo、sing-box、Stash、Loon、Quantumult X、Shadowrocket、Surge');
	}

	let parsed;
	switch (detectedFormat) {
		case 'mihomo':
		case 'stash':
			parsed = parseYamlOverride(rawContent, detectedFormat, defaultTemplate);
			break;
		case 'singbox':
			parsed = parseSingBoxOverride(rawContent, defaultTemplate);
			break;
		case 'qx':
			parsed = parseQxOverride(rawContent, defaultTemplate);
			break;
		case 'loon':
		case 'surge':
		case 'shadowrocket':
			parsed = parseIniStyleOverride(rawContent, detectedFormat, defaultTemplate);
			break;
		default:
			throw new Error(`暂不支持该覆写配置格式: ${detectedFormat}`);
	}

	const canonicalConfig = stripStaticNodesFromCanonical(parsed.canonicalConfig);
	const groupsCount = Array.isArray(canonicalConfig['proxy-groups']) ? canonicalConfig['proxy-groups'].length : 0;
	const rulesCount = Array.isArray(canonicalConfig.rules) ? canonicalConfig.rules.length : 0;
	const providersCount = isPlainObject(canonicalConfig['rule-providers']) ? Object.keys(canonicalConfig['rule-providers']).length : 0;

	if (groupsCount === 0 && rulesCount === 0) {
		throw new Error('未在配置中解析到有效的策略组或分流规则');
	}

	return {
		detectedFormat,
		formatLabel: getFormatLabel(detectedFormat),
		canonicalConfig,
		warnings: parsed.warnings,
		summary: {
			proxyGroups: groupsCount,
			rules: rulesCount,
			ruleProviders: providersCount
		}
	};
}

export { MAX_OVERRIDE_BYTES };
