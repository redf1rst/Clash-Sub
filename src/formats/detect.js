import { parse as parseYaml } from 'yaml';

const FORMAT_LABELS = {
	mihomo: 'Mihomo (Clash Meta)',
	singbox: 'sing-box',
	stash: 'Stash',
	loon: 'Loon',
	qx: 'Quantumult X',
	shadowrocket: 'Shadowrocket',
	surge: 'Surge'
};

const SUPPORTED_FORMATS = new Set(Object.keys(FORMAT_LABELS));

const PROXY_URI_LINE_REGEX = /^(vmess|vless|ss|ssr|hysteria|hysteria2|hy2|trojan|tuic|socks5|snell|wg|wireguard|mieru|anytls|ssh|https?):\/\//i;
const QX_SERVER_LINE_REGEX = /^(shadowsocks|vmess|vless|trojan|http|socks5|anytls)\s*=\s*[^,\s]+:\d+\s*,/i;
const QX_POLICY_LINE_REGEX = /^(static|available|url-latency-benchmark|round-robin|dest-hash|ssid)\s*=/i;
const QX_EXCLUSIVE_RULE_LINE_REGEX = /^(host|host-suffix|host-keyword|host-wildcard|ip6-cidr)\s*,/i;

function normalizeFormatName(value) {
	const raw = String(value || '').trim().toLowerCase();
	if (!raw || raw === 'auto') return '';
	if (raw === 'clash' || raw === 'clash-meta' || raw === 'clashmeta' || raw === 'mihomo') return 'mihomo';
	if (raw === 'sing-box' || raw === 'singbox') return 'singbox';
	if (raw === 'stash' || raw === 'stoverride') return 'stash';
	if (raw === 'loon') return 'loon';
	if (raw === 'qx' || raw === 'quantumultx' || raw === 'quantumult-x' || raw === 'quantumult x') return 'qx';
	if (raw === 'shadowrocket' || raw === 'shadowsocket' || raw === 'rocket') return 'shadowrocket';
	if (raw === 'surge') return 'surge';
	return SUPPORTED_FORMATS.has(raw) ? raw : '';
}

function getFormatLabel(format) {
	return FORMAT_LABELS[format] || format || '未知格式';
}

// 去除 JSONC 注释（// 和 /* */）与尾逗号，仅在标准 JSON.parse 失败时回退使用
export function stripJsonCommentsAndTrailingCommas(text) {
	let out = '';
	let inString = false;
	let escaped = false;
	let inLineComment = false;
	let inBlockComment = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		const next = text[i + 1];

		if (inLineComment) {
			if (ch === '\n') {
				inLineComment = false;
				out += ch;
			}
			continue;
		}
		if (inBlockComment) {
			if (ch === '*' && next === '/') {
				inBlockComment = false;
				i++;
			}
			continue;
		}
		if (inString) {
			out += ch;
			if (escaped) {
				escaped = false;
			} else if (ch === '\\') {
				escaped = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === '/' && next === '/') {
			inLineComment = true;
			i++;
			continue;
		}
		if (ch === '/' && next === '*') {
			inBlockComment = true;
			i++;
			continue;
		}
		out += ch;
	}

	return out.replace(/,\s*([}\]])/g, '$1');
}

export function tryParseJsonLoose(text) {
	const trimmed = String(text || '').replace(/^\uFEFF/, '').trim();
	if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
	const parseOnce = candidate => {
		try {
			return JSON.parse(candidate);
		} catch {
			try {
				return JSON.parse(stripJsonCommentsAndTrailingCommas(candidate));
			} catch {
				return null;
			}
		}
	};
	const direct = parseOnce(trimmed);
	if (direct !== null) return direct;

	// 支持从配置文件中直接复制出来的多个逗号分隔 JSON 片段（如 sing-box outbounds 中的多条 `{...}, {...},`）
	const stripped = stripJsonCommentsAndTrailingCommas(trimmed).replace(/,\s*$/, '').trim();
	if (stripped.startsWith('{') && stripped.endsWith('}')) {
		const wrapped = parseOnce(`[${stripped}]`);
		if (Array.isArray(wrapped) && wrapped.length > 0) return wrapped;
	}
	return null;
}

export function decodeBase64Utf8(value) {
	const compact = String(value || '').replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!compact || compact.length < 12 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
	const padded = compact + '='.repeat((4 - (compact.length % 4)) % 4);
	try {
		const binary = atob(padded);
		const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '').trim();
	} catch {
		return null;
	}
}

// 解析 INI 风格分段，返回 Map<lowercaseSectionName, string[]>
export function parseIniSections(text) {
	const sections = new Map();
	let current = '';
	sections.set('', []);

	for (const rawLine of String(text || '').split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const sectionMatch = line.match(/^\[([^\]]+)\]$/);
		if (sectionMatch) {
			current = sectionMatch[1].trim().toLowerCase();
			if (!sections.has(current)) sections.set(current, []);
			continue;
		}
		sections.get(current).push(line);
	}
	return sections;
}

// 解析逗号分隔列表，尊重双引号/单引号内部逗号
export function splitCsvRespectQuotes(input) {
	const result = [];
	let current = '';
	let quote = '';

	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (quote) {
			if (ch === '\\' && i + 1 < input.length) {
				current += input[i + 1];
				i++;
				continue;
			}
			if (ch === quote) {
				quote = '';
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === ',') {
			result.push(current.trim());
			current = '';
			continue;
		}
		current += ch;
	}
	result.push(current.trim());
	return result;
}

function unquote(value) {
	const s = String(value ?? '').trim();
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
		return s.slice(1, -1);
	}
	return s;
}

function looksLikeLoonProxyLine(line) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return false;
	const rhs = line.slice(eqIdx + 1).trim();
	const parts = splitCsvRespectQuotes(rhs);
	if (parts.length < 3) return false;
	const proto = parts[0].trim();
	const protoLower = proto.toLowerCase();
	if (protoLower === 'shadowsocks' || protoLower === 'shadowsocksr') return true;
	// Loon: VMess/VLESS/Trojan/Hysteria2/Snell 在第 4/5 位置常直接放裸位置参数而非 key=value
	if (['vmess', 'vless', 'trojan', 'hysteria2', 'snell'].includes(protoLower)) {
		if (parts[3] && !parts[3].includes('=')) return true;
		if (parts.some(p => /^(transport|over-tls|salamander-password|server-ports|tls-profile|xhttp-mode|server-dns)=/i.test(p))) return true;
	}
	if (parts.some(p => /^(obfs-name|shadow-tls-password|shadow-tls-sni|server-dns|block-quic|ip-mode)=/i.test(p))) return true;
	return false;
}

function looksLikeShadowrocketProxyLine(line) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return false;
	const rhs = line.slice(eqIdx + 1).trim();
	const parts = splitCsvRespectQuotes(rhs);
	if (parts.length < 3) return false;
	return parts.slice(3).some(p => /^(method|auth|peer|obfsParam|privateKey|publicKey|allowInsecure)=/i.test(p));
}

function looksLikeSurgeProxyLine(line) {
	const eqIdx = line.indexOf('=');
	if (eqIdx <= 0) return false;
	const rhs = line.slice(eqIdx + 1).trim();
	const parts = splitCsvRespectQuotes(rhs);
	if (parts.length < 3) return false;
	const proto = parts[0].trim().toLowerCase();
	if (proto === 'tuic-v5' || proto === 'socks5-tls') return true;
	if (parts.slice(3).some(p => /^(encrypt-method|ws-path|ws-headers|vmess-aead|section-name|port-hopping|download-bandwidth|underlying-proxy|psk|tfo)=/i.test(p))) {
		return true;
	}
	if (['ss', 'snell', 'vmess', 'trojan', 'tuic', 'hysteria2', 'anytls', 'http', 'https', 'socks5', 'wireguard', 'vless'].includes(proto)) {
		return parts.slice(3).some(p => p.includes('='));
	}
	return false;
}

function detectIniClientFormat(text, sections, filename = '') {
	const lowerFile = String(filename || '').toLowerCase();
	const hasSection = name => sections.has(name);

	// 1. Quantumult X 独占段落与行语法
	const qxSectionKeys = ['server_local', 'server_remote', 'policy', 'filter_local', 'filter_remote', 'rewrite_local', 'rewrite_remote', 'task_local'];
	if (qxSectionKeys.some(hasSection)) return 'qx';

	const nonCommentLines = String(text || '')
		.split(/\r?\n/)
		.map(l => l.trim())
		.filter(l => l && !l.startsWith('#') && !l.startsWith(';') && !l.startsWith('//'));

	const hasSurgeLikeSections = hasSection('proxy') || hasSection('proxy group') || hasSection('rule') || hasSection('remote rule') || hasSection('remote proxy');
	const qxServerCount = nonCommentLines.filter(l => QX_SERVER_LINE_REGEX.test(l)).length;
	const qxPolicyCount = nonCommentLines.filter(l => QX_POLICY_LINE_REGEX.test(l)).length;
	const qxExclusiveRuleCount = nonCommentLines.filter(l => QX_EXCLUSIVE_RULE_LINE_REGEX.test(l)).length;
	if (!hasSurgeLikeSections && (qxServerCount > 0 || qxPolicyCount > 0 || qxExclusiveRuleCount > 0)) {
		return 'qx';
	}

	// 2. Loon 独占段落
	if (hasSection('remote proxy') || hasSection('remote rule') || hasSection('remote filter') || hasSection('mitm') && /doh-server\s*=/i.test(text)) {
		return 'loon';
	}

	// 3. 逐行分析 [Proxy] 与 [General]
	const generalLines = (sections.get('general') || []).filter(l => !l.startsWith('#') && !l.startsWith(';'));
	const proxyLines = (sections.get('proxy') || []).filter(l => !l.startsWith('#') && !l.startsWith(';'));
	const groupLines = (sections.get('proxy group') || []).filter(l => !l.startsWith('#') && !l.startsWith(';'));
	const candidateProxyLines = proxyLines.length > 0 ? proxyLines : nonCommentLines.filter(l => l.includes('=') && l.includes(','));

	let loonScore = 0;
	let surgeScore = 0;
	let rocketScore = 0;

	if (lowerFile.includes('loon')) loonScore += 3;
	if (lowerFile.includes('surge')) surgeScore += 3;
	if (lowerFile.includes('shadowrocket') || lowerFile.includes('rocket')) rocketScore += 3;
	if (lowerFile.includes('quantumult') || lowerFile.includes('qx')) return 'qx';

	for (const line of generalLines) {
		if (/^(doh-server|proxy-test-url|resource-parser|geoip-url|switch-node-after-failure-times)\s*=/i.test(line)) loonScore += 3;
		if (/^(bypass-system|bypass-tun|dns-fallback-system|private-ip-answer|ipv6-vif|update-url.*shadowrocket)\s*=/i.test(line)) rocketScore += 3;
		if (/^(loglevel|encrypted-dns-server|internet-test-url|http-listen|socks5-listen|enhanced-mode-by-rule|compatibility-mode)\s*=/i.test(line)) surgeScore += 3;
	}

	for (const line of groupLines) {
		if (/\bimg-url\s*=/i.test(line) || /\bfast-switch\s*=/i.test(line)) loonScore += 2;
		if (/\bpolicy-regex-filter\s*=/i.test(line) || /\binclude-all-proxies\s*=/i.test(line) || /\bpolicy-path\s*=/i.test(line)) surgeScore += 3;
	}

	for (const line of candidateProxyLines) {
		if (looksLikeLoonProxyLine(line)) loonScore += 3;
		if (looksLikeShadowrocketProxyLine(line)) rocketScore += 3;
		if (looksLikeSurgeProxyLine(line)) surgeScore += 2;
	}

	// [WireGuard xxx] 段是 Surge 典型特征
	for (const key of sections.keys()) {
		if (key.startsWith('wireguard ')) surgeScore += 4;
	}

	if (loonScore > surgeScore && loonScore > rocketScore && loonScore > 0) return 'loon';
	if (rocketScore > surgeScore && rocketScore > loonScore && rocketScore > 0) return 'shadowrocket';
	if (surgeScore > 0) return 'surge';

	// 若具备标准 [Proxy]/[Proxy Group]/[Rule] 段落但特征不明显，默认归为 Surge（Shadowrocket 亦兼容此语法）
	if (hasSection('proxy') || hasSection('proxy group') || hasSection('rule')) {
		return 'surge';
	}

	return '';
}

function detectYamlClientFormat(rawText, parsed, filename = '') {
	const lowerFile = String(filename || '').toLowerCase();
	if (lowerFile.endsWith('.stoverride') || lowerFile.includes('stash')) return 'stash';

	// Stash 覆写注释指令
	if (/#!(replace|append)\b/i.test(rawText)) return 'stash';

	const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	const hasMihomoSpecific =
		'find-process-mode' in obj ||
		'unified-delay' in obj ||
		'tcp-concurrent' in obj ||
		'sniffer' in obj ||
		'geodata-mode' in obj ||
		'geox-url' in obj ||
		Boolean(obj.dns && ('respect-rules' in obj.dns || 'direct-nameserver' in obj.dns)) ||
		(Array.isArray(obj['proxy-groups']) && obj['proxy-groups'].some(g => g && ('include-all-proxies' in g || 'include-all-providers' in g))) ||
		(obj['rule-providers'] && Object.values(obj['rule-providers']).some(p => p && p.format === 'mrs'));

	const hasStashSpecific =
		('name' in obj && 'desc' in obj && !('proxies' in obj) && ('rules' in obj || 'dns' in obj || 'proxy-groups' in obj || 'rule-providers' in obj)) ||
		'tiles' in obj ||
		'script-providers' in obj ||
		'http' in obj && typeof obj.http === 'object' && ('mitm' in obj.http || 'rewrite' in obj.http) ||
		(Array.isArray(obj['proxy-groups']) && obj['proxy-groups'].some(g => g && 'include-all' in g && !('include-all-proxies' in g))) ||
		(obj['rule-providers'] && Object.values(obj['rule-providers']).some(p => p && (p.behavior === 'domain-text' || p.behavior === 'ipcidr-text')));

	if (hasStashSpecific && !hasMihomoSpecific) return 'stash';
	return 'mihomo';
}

/**
 * 自动识别文本内容所属软件格式（mihomo / singbox / stash / loon / qx / shadowrocket / surge）
 */
export function detectSoftwareFormat(content, options = {}) {
	const filename = String(options.filename || '');
	const hint = normalizeFormatName(options.formatHint);
	if (hint) return hint;

	const rawFull = String(content || '').replace(/^\uFEFF/, '');
	const raw = rawFull.trim();
	if (!raw) return 'unknown';

	const lowerFile = filename.toLowerCase();

	// 1. JSON：优先判断 sing-box；若是单条/数组 Clash JSON 节点归 mihomo
	const jsonParsed = tryParseJsonLoose(raw);
	if (jsonParsed && typeof jsonParsed === 'object') {
		if (!Array.isArray(jsonParsed)) {
			if (
				Array.isArray(jsonParsed.outbounds) ||
				(jsonParsed.route && typeof jsonParsed.route === 'object') ||
				Array.isArray(jsonParsed.inbounds) ||
				(jsonParsed.dns && Array.isArray(jsonParsed.dns.servers))
			) {
				return 'singbox';
			}
			if (Array.isArray(jsonParsed.proxies) || Array.isArray(jsonParsed['proxy-groups']) || Array.isArray(jsonParsed.rules)) {
				return detectYamlClientFormat(raw, jsonParsed, filename);
			}
			// 单条 outbound 对象（带 server_port）归 sing-box
			if (jsonParsed.type && jsonParsed.server && jsonParsed.server_port) {
				return 'singbox';
			}
			if (jsonParsed.type && jsonParsed.server && jsonParsed.port) {
				return 'mihomo';
			}
		} else if (jsonParsed.length > 0 && typeof jsonParsed[0] === 'object') {
			if (jsonParsed.some(item => item && 'server_port' in item && 'tag' in item)) return 'singbox';
			if (jsonParsed.some(item => item && 'server' in item && 'port' in item)) return 'mihomo';
		}
	}

	// 2. 纯 URI 列表或 Base64 编码的 URI 列表 -> Shadowrocket 通用节点订阅格式
	const nonEmptyLines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#') && !l.startsWith('//') && !l.startsWith(';'));
	if (nonEmptyLines.length > 0 && nonEmptyLines.every(line => PROXY_URI_LINE_REGEX.test(line))) {
		return 'shadowrocket';
	}

	// 3. INI 风格配置 / 片段（QX / Loon / Surge / Shadowrocket .conf）
	const sections = parseIniSections(raw);
	const hasIniHeader = Array.from(sections.keys()).some(k => k !== '');
	const iniFormat = detectIniClientFormat(raw, sections, filename);
	if (iniFormat && (hasIniHeader || iniFormat === 'qx' || nonEmptyLines.some(l => l.includes('=') && l.includes(',')))) {
		return iniFormat;
	}

	// 4. 尝试 Base64 解码后递归识别（单层或双层）
	if (!raw.includes('\n') || /^[A-Za-z0-9+/=_\-\s]+$/.test(raw)) {
		const decoded = decodeBase64Utf8(raw);
		if (decoded && decoded !== raw) {
			const innerFormat = detectSoftwareFormat(decoded, { filename });
			if (innerFormat !== 'unknown') return innerFormat;
		}
	}

	// 5. YAML（Mihomo / Stash，支持缩进粘贴的片段如 "  - name: ..."，保留首行前导缩进计算公共缩进）
	if (!hasIniHeader) {
		const normalizeYamlIndent = text => {
			const rawLines = String(text || '').split(/\r?\n/).filter(l => l.trim() !== '');
			if (!rawLines.length) return '';
			// 常见复制场景：首行恰好被截掉前导空格（"- name: ..."），但后续行仍保留原配置缩进（"      type: ..."）
			const firstIndent = rawLines[0].match(/^[ \t]*/)?.[0].length || 0;
			const nonComment = rawLines.filter(l => !l.trim().startsWith('#'));
			const minIndent = Math.min(...nonComment.map(l => (l.match(/^[ \t]*/)?.[0].length || 0)));
			if (minIndent > 0) {
				return rawLines.map(l => l.slice(minIndent)).join('\n');
			}
			// 若首行无缩进且以 "- " 开头，检查次行缩进是否明显大于 2（例如被 .trim() 剥掉了首行缩进）
			if (firstIndent === 0 && rawLines.length > 1 && rawLines[0].startsWith('- ')) {
				const restMin = Math.min(...nonComment.slice(1).map(l => (l.match(/^[ \t]*/)?.[0].length || 0)));
				if (restMin > 2) {
					const shift = restMin - 2;
					return rawLines.map((l, idx) => (idx === 0 ? l : l.slice(Math.min(shift, l.match(/^[ \t]*/)?.[0].length || 0)))).join('\n');
				}
			}
			return rawLines.join('\n');
		};
		try {
			const yamlParsed = parseYaml(normalizeYamlIndent(rawFull), { maxAliasCount: 50, uniqueKeys: false });
			if (yamlParsed && typeof yamlParsed === 'object') {
				if (Array.isArray(yamlParsed)) {
					if (yamlParsed.some(item => item && typeof item === 'object' && item.type && item.server)) {
						return lowerFile.includes('stash') ? 'stash' : 'mihomo';
					}
				} else {
					const keys = Object.keys(yamlParsed);
					const clashKeys = ['proxies', 'proxy-groups', 'rules', 'rule-providers', 'dns', 'mode', 'mixed-port', 'port', 'sniffer', 'ipv6', 'tun', 'proxies-providers', 'proxy-providers', 'name', 'desc'];
					if (keys.some(k => clashKeys.includes(k))) {
						return detectYamlClientFormat(raw, yamlParsed, filename);
					}
					if (yamlParsed.type && yamlParsed.server && yamlParsed.port) {
						return lowerFile.includes('stash') ? 'stash' : 'mihomo';
					}
				}
			}
		} catch {
			// 非有效 YAML
		}
	}

	// 6. 混合文本中含有 URI 行
	if (nonEmptyLines.some(line => PROXY_URI_LINE_REGEX.test(line))) {
		return 'shadowrocket';
	}

	return 'unknown';
}

export {
	FORMAT_LABELS,
	PROXY_URI_LINE_REGEX,
	SUPPORTED_FORMATS,
	getFormatLabel,
	normalizeFormatName,
	unquote
};
