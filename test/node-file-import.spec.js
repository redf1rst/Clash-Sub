import { describe, expect, it, beforeEach } from 'vitest';
import appRouter from '../src/index.js';
import { detectSoftwareFormat } from '../src/formats/detect.js';
import { parseNodesFromContent } from '../src/formats/node-parsers.js';
import { createTestEnv } from './helpers/node-test-env.js';

const SAMPLES = {
	mihomo: `
ipv6: true
find-process-mode: strict
proxies:
  - name: HK-Mihomo-01
    type: vless
    server: hk-mihomo.example.com
    port: 443
    uuid: 11111111-1111-1111-1111-111111111111
    tls: true
    network: ws
    ws-opts:
      path: /vless
      headers:
        Host: cdn.example.com
  - name: JP-Hy2-01
    type: hysteria2
    server: jp-hy2.example.com
    port: 8443
    password: hy2-password
    sni: jp-hy2.example.com
`,
	stash: `
name: Stash Nodes
desc: Custom stash config
proxies:
  - name: SG-Stash-01
    type: trojan
    server: sg-stash.example.com
    port: 443
    password: stash-password
    sni: sg-stash.example.com
proxy-groups:
  - name: Proxy
    type: select
    include-all: true
`,
	singbox: JSON.stringify({
		outbounds: [
			{ type: 'selector', tag: 'proxy', outbounds: ['US-SB-01', 'JP-SB-02', 'direct'] },
			{
				type: 'vless',
				tag: 'US-SB-01',
				server: 'us-sb.example.com',
				server_port: 443,
				uuid: '22222222-2222-2222-2222-222222222222',
				flow: 'xtls-rprx-vision',
				tls: {
					enabled: true,
					server_name: 'www.microsoft.com',
					utls: { enabled: true, fingerprint: 'chrome' },
					reality: { enabled: true, public_key: 'pub-key-123', short_id: 'abcd' }
				}
			},
			{
				type: 'hysteria2',
				tag: 'JP-SB-02',
				server: 'jp-sb.example.com',
				server_port: 443,
				password: 'sb-hy2-password',
				obfs: { type: 'salamander', password: 'obfs-pwd' },
				tls: { enabled: true, server_name: 'jp-sb.example.com', insecure: true }
			},
			{ type: 'direct', tag: 'direct' }
		],
		route: { final: 'proxy' }
	}, null, 2),
	loon: `
[General]
doh-server = https://223.5.5.5/dns-query

[Proxy]
HK-Loon-SS = Shadowsocks, hk-loon.example.com, 8388, aes-256-gcm, "ss-pass", obfs-name=http, obfs-host=bing.com, udp=true
US-Loon-VLESS = VLESS, us-loon.example.com, 443, "33333333-3333-3333-3333-333333333333", transport=ws, path=/ws, host=cdn.loon.example, over-tls=true, sni=us-loon.example.com, udp=true
JP-Loon-Hy2 = Hysteria2, jp-loon.example.com, 8443, "hy2-pass", sni=jp-loon.example.com, salamander-password=sal-pwd, download-bandwidth=200
`,
	qx: `
[server_local]
shadowsocks=hk-qx.example.com:8388, method=chacha20-ietf-poly1305, password=qx-ss-pass, obfs=http, obfs-host=bing.com, udp-relay=true, tag=HK-QX-SS
vmess=jp-qx.example.com:443, method=auto, password=44444444-4444-4444-4444-444444444444, obfs=wss, obfs-host=jp-qx.example.com, obfs-uri=/vmess, tls-verification=false, aead=true, tag=JP-QX-VMess
trojan=sg-qx.example.com:443, password=qx-trojan-pass, over-tls=true, tls-host=sg-qx.example.com, udp-relay=true, tag=SG-QX-Trojan
`,
	shadowrocketUri: [
		'ss://YWVzLTI1Ni1nY206cm9ja2V0LXBhc3M=@hk-sr.example.com:8388#HK-SR-SS',
		'trojan://sr-trojan-pass@jp-sr.example.com:443?sni=jp-sr.example.com#JP-SR-Trojan',
		'hysteria2://sr-hy2-pass@us-sr.example.com:8443?sni=us-sr.example.com#US-SR-Hy2'
	].join('\n'),
	shadowrocketConf: `
[General]
bypass-system = true
bypass-tun = 10.0.0.0/8

[Proxy]
HK-SR-Conf = ss, hk-sr-conf.example.com, 8388, method=aes-256-gcm, password=conf-pass, obfs=http, obfsParam=bing.com
US-SR-Trojan = trojan, us-sr-conf.example.com, 443, password=tr-pass, peer=us-sr-conf.example.com, allowInsecure=1
`,
	surge: `
[General]
loglevel = notify
encrypted-dns-server = https://223.5.5.5/dns-query

[Proxy]
HK-Surge-SS = ss, hk-surge.example.com, 8388, encrypt-method=aes-256-gcm, password=surge-ss-pass, udp-relay=true
US-Surge-VMess = vmess, us-surge.example.com, 443, username=55555555-5555-5555-5555-555555555555, encrypt-method=auto, ws=true, ws-path=/vm, ws-headers=Host:ws.surge.example, tls=true, sni=us-surge.example.com, vmess-aead=true
JP-Surge-Hy2 = hysteria2, jp-surge.example.com, 8443, password=surge-hy2-pass, sni=jp-surge.example.com, download-bandwidth=300
SG-Surge-WG = wireguard, section-name=SGWG

[WireGuard SGWG]
private-key = priv-key-base64
self-ip = 172.16.0.2
mtu = 1280
peer = (public-key = pub-key-base64, allowed-ips = "0.0.0.0/0, ::/0", endpoint = sg-wg.example.com:51820)
`
};

describe('multi-software node file detection and parsing (7 clients)', () => {
	it('detects all 7 client formats accurately', () => {
		expect(detectSoftwareFormat(SAMPLES.mihomo)).toBe('mihomo');
		expect(detectSoftwareFormat(SAMPLES.stash)).toBe('stash');
		expect(detectSoftwareFormat(SAMPLES.singbox)).toBe('singbox');
		expect(detectSoftwareFormat(SAMPLES.loon)).toBe('loon');
		expect(detectSoftwareFormat(SAMPLES.qx)).toBe('qx');
		expect(detectSoftwareFormat(SAMPLES.shadowrocketUri)).toBe('shadowrocket');
		expect(detectSoftwareFormat(SAMPLES.shadowrocketConf)).toBe('shadowrocket');
		expect(detectSoftwareFormat(SAMPLES.surge)).toBe('surge');
	});

	it('parses Mihomo & Stash YAML nodes', () => {
		const mihomo = parseNodesFromContent(SAMPLES.mihomo);
		expect(mihomo.detectedFormat).toBe('mihomo');
		expect(mihomo.proxies).toHaveLength(2);
		expect(mihomo.proxies[0]).toMatchObject({ name: 'HK-Mihomo-01', type: 'vless', server: 'hk-mihomo.example.com', port: 443 });
		expect(mihomo.proxies[1]).toMatchObject({ name: 'JP-Hy2-01', type: 'hysteria2', port: 8443 });

		const stash = parseNodesFromContent(SAMPLES.stash, { filename: 'my.stoverride' });
		expect(stash.detectedFormat).toBe('stash');
		expect(stash.proxies).toHaveLength(1);
		expect(stash.proxies[0]).toMatchObject({ name: 'SG-Stash-01', type: 'trojan', server: 'sg-stash.example.com', port: 443 });
	});

	it('parses sing-box JSON outbounds (including Reality & Hysteria2) and skips group/direct outbounds', () => {
		const res = parseNodesFromContent(SAMPLES.singbox);
		expect(res.detectedFormat).toBe('singbox');
		expect(res.proxies).toHaveLength(2);
		expect(res.proxies[0]).toMatchObject({
			name: 'US-SB-01',
			type: 'vless',
			server: 'us-sb.example.com',
			port: 443,
			flow: 'xtls-rprx-vision',
			'client-fingerprint': 'chrome',
			'reality-opts': { 'public-key': 'pub-key-123', 'short-id': 'abcd' }
		});
		expect(res.proxies[1]).toMatchObject({
			name: 'JP-SB-02',
			type: 'hysteria2',
			obfs: 'salamander',
			'obfs-password': 'obfs-pwd',
			'skip-cert-verify': true
		});
	});

	it('parses Loon [Proxy] nodes with positional & quoted arguments', () => {
		const res = parseNodesFromContent(SAMPLES.loon);
		expect(res.detectedFormat).toBe('loon');
		expect(res.proxies).toHaveLength(3);
		expect(res.proxies[0]).toMatchObject({
			name: 'HK-Loon-SS',
			type: 'ss',
			cipher: 'aes-256-gcm',
			password: 'ss-pass',
			plugin: 'obfs',
			'plugin-opts': { mode: 'http', host: 'bing.com' }
		});
		expect(res.proxies[1]).toMatchObject({
			name: 'US-Loon-VLESS',
			type: 'vless',
			network: 'ws',
			'ws-opts': { path: '/ws', headers: { Host: 'cdn.loon.example' } }
		});
		expect(res.proxies[2]).toMatchObject({
			name: 'JP-Loon-Hy2',
			type: 'hysteria2',
			obfs: 'salamander',
			'obfs-password': 'sal-pwd',
			down: '200 Mbps'
		});
	});

	it('parses Quantumult X [server_local] lines', () => {
		const res = parseNodesFromContent(SAMPLES.qx);
		expect(res.detectedFormat).toBe('qx');
		expect(res.proxies).toHaveLength(3);
		expect(res.proxies[0]).toMatchObject({ name: 'HK-QX-SS', type: 'ss', cipher: 'chacha20-ietf-poly1305', password: 'qx-ss-pass' });
		expect(res.proxies[1]).toMatchObject({ name: 'JP-QX-VMess', type: 'vmess', network: 'ws', tls: true, 'skip-cert-verify': true });
		expect(res.proxies[2]).toMatchObject({ name: 'SG-QX-Trojan', type: 'trojan', password: 'qx-trojan-pass', sni: 'sg-qx.example.com' });
	});

	it('parses Shadowrocket Base64 URI list and .conf file', () => {
		const b64 = Buffer.from(SAMPLES.shadowrocketUri, 'utf8').toString('base64');
		const uriRes = parseNodesFromContent(b64);
		expect(uriRes.detectedFormat).toBe('shadowrocket');
		expect(uriRes.proxies).toHaveLength(3);
		expect(uriRes.proxies.map(p => p.type)).toEqual(['ss', 'trojan', 'hysteria2']);

		const confRes = parseNodesFromContent(SAMPLES.shadowrocketConf);
		expect(confRes.detectedFormat).toBe('shadowrocket');
		expect(confRes.proxies).toHaveLength(2);
		expect(confRes.proxies[0]).toMatchObject({ name: 'HK-SR-Conf', type: 'ss', cipher: 'aes-256-gcm', password: 'conf-pass' });
		expect(confRes.proxies[1]).toMatchObject({ name: 'US-SR-Trojan', type: 'trojan', sni: 'us-sr-conf.example.com', 'skip-cert-verify': true });
	});

	it('parses Surge [Proxy] including WireGuard section reference', () => {
		const res = parseNodesFromContent(SAMPLES.surge);
		expect(res.detectedFormat).toBe('surge');
		expect(res.proxies).toHaveLength(4);
		expect(res.proxies[0]).toMatchObject({ name: 'HK-Surge-SS', type: 'ss', cipher: 'aes-256-gcm' });
		expect(res.proxies[1]).toMatchObject({
			name: 'US-Surge-VMess',
			type: 'vmess',
			network: 'ws',
			'ws-opts': { path: '/vm', headers: { Host: 'ws.surge.example' } }
		});
		expect(res.proxies[2]).toMatchObject({ name: 'JP-Surge-Hy2', type: 'hysteria2', down: '300 Mbps' });
		expect(res.proxies[3]).toMatchObject({
			name: 'SG-Surge-WG',
			type: 'wireguard',
			server: 'sg-wg.example.com',
			port: 51820,
			'private-key': 'priv-key-base64',
			'public-key': 'pub-key-base64'
		});
	});
});

describe('POST /api/proxy-collections action=importFile end-to-end', () => {
	let env;
	let collectionId;

	beforeEach(async () => {
		env = createTestEnv();
		const createRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'create', data: { name: 'MultiFormat' } })
		}), env);
		const created = await createRes.json();
		collectionId = created.collection.id;
	});

	it('imports nodes from file and deduplicates on repeated upload', async () => {
		const firstRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, filename: 'surge.conf', content: SAMPLES.surge }
			})
		}), env);
		expect(firstRes.status).toBe(200);
		const first = await firstRes.json();
		expect(first.success).toBe(true);
		expect(first.detectedFormat).toBe('surge');
		expect(first.successCount).toBe(4);
		expect(first.duplicateCount).toBe(0);

		const secondRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, filename: 'surge.conf', content: SAMPLES.surge }
			})
		}), env);
		const second = await secondRes.json();
		expect(second.success).toBe(true);
		expect(second.successCount).toBe(0);
		expect(second.duplicateCount).toBe(4);
	});

	it('detects and parses copied single/multiple node snippets directly from config files without headers', () => {
		// 1. Mihomo 缩进粘贴的单个/多个节点片段（无 proxies: 头）
		const mihomoSnippet = `
    - name: HK-Snippet-01
      type: trojan
      server: hk-snip.example.com
      port: 443
      password: pass1
    - name: JP-Snippet-02
      type: vless
      server: jp-snip.example.com
      port: 443
      uuid: 11111111-1111-1111-1111-111111111111
`;
		const mihomoRes = parseNodesFromContent(mihomoSnippet);
		expect(mihomoRes.detectedFormat).toBe('mihomo');
		expect(mihomoRes.proxies.map(p => p.name)).toEqual(['HK-Snippet-01', 'JP-Snippet-02']);

		// 2. sing-box 复制出来的多个逗号分隔 outbound 对象片段（带尾逗号、无外层 []）
		const singboxSnippet = `
{
  "type": "vless",
  "tag": "US-Snip-1",
  "server": "us1.example.com",
  "server_port": 443,
  "uuid": "22222222-2222-2222-2222-222222222222"
},
{
  "type": "hysteria2",
  "tag": "JP-Snip-2",
  "server": "jp2.example.com",
  "server_port": 8443,
  "password": "pwd"
},
`;
		const sbRes = parseNodesFromContent(singboxSnippet);
		expect(sbRes.detectedFormat).toBe('singbox');
		expect(sbRes.proxies.map(p => p.name)).toEqual(['US-Snip-1', 'JP-Snip-2']);

		// 3. Loon 单条/多条节点行（无 [Proxy] 段落头）
		const loonSnippet = 'HK-Loon-Snip = Shadowsocks, hk.example.com, 8388, aes-256-gcm, "ss-pass", udp=true';
		const loonRes = parseNodesFromContent(loonSnippet);
		expect(loonRes.detectedFormat).toBe('loon');
		expect(loonRes.proxies).toHaveLength(1);
		expect(loonRes.proxies[0].name).toBe('HK-Loon-Snip');

		// 4. Quantumult X 节点行（无 [server_local] 段落头）
		const qxSnippet = 'trojan=sg.example.com:443, password=tr-pass, over-tls=true, tls-host=sg.example.com, tag=SG-QX-Snip';
		const qxRes = parseNodesFromContent(qxSnippet);
		expect(qxRes.detectedFormat).toBe('qx');
		expect(qxRes.proxies).toHaveLength(1);
		expect(qxRes.proxies[0].name).toBe('SG-QX-Snip');

		// 5. Surge 节点行（无 [Proxy] 段落头）
		const surgeSnippet = 'US-Surge-Snip = ss, us.example.com, 8388, encrypt-method=aes-256-gcm, password=pw, udp-relay=true';
		const surgeRes = parseNodesFromContent(surgeSnippet);
		expect(surgeRes.detectedFormat).toBe('surge');
		expect(surgeRes.proxies).toHaveLength(1);
		expect(surgeRes.proxies[0].name).toBe('US-Surge-Snip');

		// 6. Shadowrocket .conf 节点行（无 [Proxy] 段落头）
		const srSnippet = 'JP-SR-Snip = trojan, jp.example.com, 443, password=tr, peer=jp.example.com, allowInsecure=1';
		const srRes = parseNodesFromContent(srSnippet);
		expect(srRes.detectedFormat).toBe('shadowrocket');
		expect(srRes.proxies).toHaveLength(1);
		expect(srRes.proxies[0].name).toBe('JP-SR-Snip');
	});

	it('rejects proxies missing required protocol credentials and reports missing fields while allowing optional fields to be omitted', async () => {
		// 1. Mihomo YAML：缺 uuid 的 vless、缺 cipher/password 的 ss、缺 password 的 trojan 被拒绝，完整节点与无认证 socks5 正常通过
		const yamlMixed = `
proxies:
  - name: Bad-VLESS
    type: vless
    server: vless.example.com
    port: 443
  - name: Bad-SS
    type: ss
    server: ss.example.com
    port: 8388
  - name: Bad-Trojan
    type: trojan
    server: trojan.example.com
    port: 443
  - name: Good-Socks5-NoAuth
    type: socks5
    server: socks.example.com
    port: 1080
  - name: Good-Trojan
    type: trojan
    server: good.example.com
    port: 443
    password: secret
`;
		const yamlRes = parseNodesFromContent(yamlMixed);
		expect(yamlRes.proxies.map(p => p.name)).toEqual(['Good-Socks5-NoAuth', 'Good-Trojan']);
		expect(yamlRes.diagnostics.some(d => d.includes('Bad-VLESS') && d.includes('uuid'))).toBe(true);
		expect(yamlRes.diagnostics.some(d => d.includes('Bad-SS') && d.includes('cipher') && d.includes('password'))).toBe(true);
		expect(yamlRes.diagnostics.some(d => d.includes('Bad-Trojan') && d.includes('password'))).toBe(true);

		// 2. Quantumult X .conf：包含缺失 password/method 的节点行，拒绝并提示缺失项；同时确认不含 [server_local] 的纯规则 .conf 不会乱报误解析
		const qxBad = `
[server_local]
shadowsocks=hk.example.com:8388, tag=QX-NoCred
trojan=jp.example.com:443, over-tls=true, tag=QX-NoPass
`;
		const qxApiRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, content: qxBad }
			})
		}), env);
		expect(qxApiRes.status).toBe(400);
		const qxData = await qxApiRes.json();
		expect(qxData.detectedFormat).toBe('qx');
		expect(qxData.error).toContain('QX-NoCred');
		expect(qxData.error).toContain('cipher');
		expect(qxData.error).toContain('password');
		expect(qxData.diagnostics.some(d => d.includes('QX-NoPass') && d.includes('password'))).toBe(true);

		// 3. 仅有 [general]/[filter_local] 而无 [server_local] 的 QX .conf 不应误把规则行当作节点行报一堆乱码错
		const qxRulesOnly = `
[general]
dns_exclusion_list = *.local

[filter_local]
host-suffix, example.com, proxy
final, proxy
`;
		const qxRulesRes = parseNodesFromContent(qxRulesOnly);
		expect(qxRulesRes.detectedFormat).toBe('qx');
		expect(qxRulesRes.proxies).toHaveLength(0);
		expect(qxRulesRes.diagnostics).toHaveLength(0);

		// 4. Surge/Loon 缺失凭据以及缺少 server/port 同样输出节点名与缺失项
		const surgeBad = `
[Proxy]
Surge-NoPass = ss, hk.example.com, 8388, encrypt-method=aes-256-gcm
Surge-NoPsk = snell, jp.example.com, 443, version=4
Surge-NoPort = trojan, us.example.com
`;
		const surgeRes = parseNodesFromContent(surgeBad);
		expect(surgeRes.proxies).toHaveLength(0);
		expect(surgeRes.diagnostics.some(d => d.includes('Surge-NoPass') && d.includes('password'))).toBe(true);
		expect(surgeRes.diagnostics.some(d => d.includes('Surge-NoPsk') && d.includes('psk'))).toBe(true);
		expect(surgeRes.diagnostics.some(d => d.includes('Surge-NoPort') && d.includes('port'))).toBe(true);

		// 5. 文件导入部分成功时，响应 diagnostics 完整返回节点名与缺失项明细
		const partialFile = `
[Proxy]
Valid-SS = ss, hk.example.com, 8388, encrypt-method=aes-256-gcm, password=ok
Missing-Cred = trojan, jp.example.com, 443, sni=jp.example.com
Missing-Port = ss, us.example.com
`;
		const partialRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, filename: 'surge-mixed.conf', content: partialFile }
			})
		}), env);
		expect(partialRes.status).toBe(200);
		const partialData = await partialRes.json();
		expect(partialData.successCount).toBe(1);
		expect(partialData.errorCount).toBe(2);
		expect(partialData.diagnostics.some(d => d.includes('Missing-Cred') && d.includes('password'))).toBe(true);
		expect(partialData.diagnostics.some(d => d.includes('Missing-Port') && d.includes('port'))).toBe(true);
	});

	it('supports reordering proxies manually and restoring region sort while preserving custom order on config export', async () => {
		const importRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, filename: 'surge.conf', content: SAMPLES.surge }
			})
		}), env);
		expect(importRes.status).toBe(200);

		const listBefore = await (await appRouter.fetch(new Request('http://example.com/api/proxy-collections'), env)).json();
		const namesBefore = listBefore.find(c => c.id === collectionId).proxies.map(p => p.name);
		expect(namesBefore).toEqual(['US-Surge-VMess', 'JP-Surge-Hy2', 'SG-Surge-WG', 'HK-Surge-SS']);

		// 将末尾的 HK-Surge-SS 拖拽移动到第 1 位（index 3 -> 0）
		const moveRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'reorderProxies',
				collectionId,
				data: { collectionId, fromIndex: 3, toIndex: 0 }
			})
		}), env);
		expect(moveRes.status).toBe(200);
		const movedData = await moveRes.json();
		expect(movedData.proxies.map(p => p.name)).toEqual(['HK-Surge-SS', 'US-Surge-VMess', 'JP-Surge-Hy2', 'SG-Surge-WG']);

		// 导出配置时尊重手动排序结果
		const cfgRes = await appRouter.fetch(new Request(`http://example.com/clash/proxies/${collectionId}`), env);
		expect(cfgRes.status).toBe(200);
		const cfgText = await cfgRes.text();
		expect(cfgText.indexOf('HK-Surge-SS')).toBeLessThan(cfgText.indexOf('US-Surge-VMess'));

		// 恢复默认按国家排序
		const resetSortRes = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'reorderProxies',
				collectionId,
				data: { collectionId, mode: 'region' }
			})
		}), env);
		expect(resetSortRes.status).toBe(200);
		const resetData = await resetSortRes.json();
		expect(resetData.proxies.map(p => p.name)).toEqual(['US-Surge-VMess', 'JP-Surge-Hy2', 'SG-Surge-WG', 'HK-Surge-SS']);
	});

	it('returns 400 when uploaded file has no valid proxies', async () => {
		const res = await appRouter.fetch(new Request('http://example.com/api/proxy-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				action: 'importFile',
				collectionId,
				data: { collectionId, filename: 'empty.txt', content: '# nothing here' }
			})
		}), env);
		expect(res.status).toBe(400);
		const data = await res.json();
		expect(data.error).toBeTruthy();
	});
});
