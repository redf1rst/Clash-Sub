import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import appRouter from '../src/index.js';
import { createFetchMock, createTestEnv } from './helpers/node-test-env.js';

const fetchMock = createFetchMock();

const CUSTOM_OVERRIDES = {
	mihomo: `
ipv6: false
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - https://1.1.1.1/dns-query
  direct-nameserver:
    - https://223.5.5.5/dns-query
proxy-groups:
  - name: CustomProxy
    type: select
    include-all-proxies: true
    proxies:
      - AutoFast
      - DIRECT
  - name: AutoFast
    type: url-test
    include-all-proxies: true
    url: https://www.gstatic.com/generate_204
    interval: 300
rule-providers:
  google_domain:
    type: http
    interval: 86400
    behavior: domain
    format: mrs
    url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.mrs
    path: ./ruleset/google_domain.mrs
rules:
  - DOMAIN-SUFFIX,custom-rule.example,CustomProxy
  - RULE-SET,google_domain,CustomProxy
  - DOMAIN-SUFFIX,cn,DIRECT
  - MATCH,CustomProxy
`,
	stash: `
name: Custom Stash Override
desc: Test stash override
proxy-groups:
  - name: StashMain
    type: select
    include-all: true
    proxies:
      - DIRECT
rules:
  - DOMAIN-SUFFIX,stash-only.example,StashMain
  - MATCH,StashMain
`,
	singbox: JSON.stringify({
		dns: {
			servers: [
				{ tag: 'local', address: 'https://223.5.5.5/dns-query', detour: 'DIRECT' },
				{ tag: 'remote', address: 'https://8.8.8.8/dns-query', detour: 'SBMain' }
			]
		},
		outbounds: [
			{ type: 'selector', tag: 'SBMain', outbounds: ['SBAuto', 'StaticNode', 'DIRECT'] },
			{ type: 'urltest', tag: 'SBAuto', outbounds: ['StaticNode'], url: 'https://www.gstatic.com/generate_204', interval: '300s' },
			{ type: 'shadowsocks', tag: 'StaticNode', server: '1.1.1.1', server_port: 8388, method: 'aes-256-gcm', password: 'ignored' },
			{ type: 'direct', tag: 'DIRECT' }
		],
		route: {
			rule_set: [
				{ tag: 'geosite-openai', type: 'remote', format: 'binary', url: 'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@sing/geo/geosite/openai.srs', download_detour: 'DIRECT' }
			],
			rules: [
				{ domain_suffix: ['singbox-custom.example'], outbound: 'SBMain' },
				{ rule_set: ['geosite-openai'], outbound: 'SBMain' },
				{ domain_suffix: ['cn'], outbound: 'DIRECT' }
			],
			final: 'SBMain'
		}
	}),
	loon: `
[General]
ipv6 = true
doh-server = https://223.5.5.5/dns-query

[Proxy Group]
LoonMain = select, LoonAuto, DIRECT
LoonAuto = url-test, url=http://www.gstatic.com/generate_204, interval=300, tolerance=80

[Remote Rule]
https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Loon/OpenAI/OpenAI.list, policy=LoonMain, tag=OpenAI, enabled=true

[Rule]
DOMAIN-SUFFIX,loon-custom.example,LoonMain
GEOIP,CN,DIRECT
FINAL,LoonMain
`,
	qx: `
[general]
dns_exclusion_list = *.local

[dns]
doh-server = https://223.5.5.5/dns-query

[policy]
static=QXMain, QXAuto, direct
url-latency-benchmark=QXAuto, server-tag-regex=.+, check-interval=300, tolerance=80

[filter_remote]
https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/QuantumultX/OpenAI/OpenAI.list, tag=OpenAI, force-policy=QXMain, update-interval=86400, enabled=true

[filter_local]
host-suffix, qx-custom.example, QXMain
geoip, cn, direct
final, QXMain
`,
	surge: `
[General]
loglevel = notify
encrypted-dns-server = https://223.5.5.5/dns-query

[Proxy Group]
SurgeMain = select, SurgeAuto, DIRECT, include-all-proxies=true
SurgeAuto = url-test, include-all-proxies=true, url=http://www.gstatic.com/generate_204, interval=300

[Rule]
DOMAIN-SUFFIX,surge-custom.example,SurgeMain
RULE-SET,https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Surge/OpenAI/OpenAI.list,SurgeMain
GEOIP,CN,DIRECT
FINAL,SurgeMain
`,
	shadowrocket: `
[General]
bypass-system = true
bypass-tun = 10.0.0.0/8

[Proxy Group]
RocketMain = select, DIRECT

[Rule]
DOMAIN-SUFFIX,rocket-custom.example,RocketMain
GEOIP,CN,DIRECT
FINAL,RocketMain
`
};

describe('shared global override config API & cross-client conversion', () => {
	let env;

	beforeEach(async () => {
		env = createTestEnv();
		fetchMock.activate();
		fetchMock.disableNetConnect();

		// 准备一个节点集合和一个订阅集合
		await env.CLASH_KV.put('proxy_collections', JSON.stringify([{
			id: 'proxy_shared_1',
			name: 'SharedProxy',
			proxies: [
				{ name: 'HK-01', type: 'ss', server: 'hk.example.com', port: 8388, cipher: 'aes-256-gcm', password: 'secret', udp: true },
				{ name: 'US-01', type: 'trojan', server: 'us.example.com', port: 443, password: 'secret', sni: 'us.example.com', udp: true }
			]
		}]));
		await env.CLASH_KV.put('sub_collections', JSON.stringify([{
			id: 'sub_shared_1',
			name: 'SharedSub',
			subscriptions: ['https://feed-shared.example/sub'],
			subscriptionNames: ['FeedA'],
			enablePrefix: true
		}]));

		fetchMock.get('https://feed-shared.example').intercept({ path: '/sub' }).reply(200, `proxies:
  - name: HK-01
    type: ss
    server: hk.example.com
    port: 8388
    cipher: aes-256-gcm
    password: secret
    udp: true
  - name: US-01
    type: trojan
    server: us.example.com
    port: 443
    password: secret
    sni: us.example.com
    udp: true
`).persist();
	});

	afterEach(() => {
		fetchMock.deactivate();
	});

	it('returns default template initially and syncs custom override across BOTH proxy & subscription collections', async () => {
		const getInit = await appRouter.fetch(new Request('http://example.com/api/override-config'), env);
		expect(getInit.status).toBe(200);
		const initData = await getInit.json();
		expect(initData.isCustom).toBe(false);
		expect(initData.rawContent).toContain('🚀 默认代理');

		// 保存自定义覆写配置
		const saveRes = await appRouter.fetch(new Request('http://example.com/api/override-config', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'save', data: { content: CUSTOM_OVERRIDES.mihomo, filename: 'custom.yaml' } })
		}), env);
		expect(saveRes.status).toBe(200);
		const saved = await saveRes.json();
		expect(saved.success).toBe(true);
		expect(saved.detectedFormat).toBe('mihomo');

		// 节点集合与订阅集合同步采用同一份覆写配置
		const proxyYaml = parseYaml(await (await appRouter.fetch(new Request('http://example.com/clash/proxies/proxy_shared_1'), env)).text());
		const subYaml = parseYaml(await (await appRouter.fetch(new Request('http://example.com/clash/submerge/sub_shared_1'), env)).text());

		expect(proxyYaml.ipv6).toBe(false);
		expect(subYaml.ipv6).toBe(false);
		expect(proxyYaml['proxy-groups'].map(g => g.name)).toEqual(['CustomProxy', 'AutoFast']);
		expect(subYaml['proxy-groups'].map(g => g.name)).toEqual(['CustomProxy', 'AutoFast']);
		expect(proxyYaml.rules).toContain('DOMAIN-SUFFIX,custom-rule.example,CustomProxy');
		expect(subYaml.rules).toContain('DOMAIN-SUFFIX,custom-rule.example,CustomProxy');

		// 恢复默认后二者同步回退
		const resetRes = await appRouter.fetch(new Request('http://example.com/api/override-config', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'reset' })
		}), env);
		expect((await resetRes.json()).success).toBe(true);

		const restoredProxy = parseYaml(await (await appRouter.fetch(new Request('http://example.com/clash/proxies/proxy_shared_1'), env)).text());
		const restoredSub = parseYaml(await (await appRouter.fetch(new Request('http://example.com/clash/submerge/sub_shared_1'), env)).text());
		expect(restoredProxy['proxy-groups'][0].name).toBe('🚀 默认代理');
		expect(restoredSub['proxy-groups'][0].name).toBe('🚀 默认代理');
	});

	it.each(Object.entries(CUSTOM_OVERRIDES))(
		'detects %s override config and exports cleanly to all 7 client targets',
		async (sourceFmt, content) => {
			const detectRes = await appRouter.fetch(new Request('http://example.com/api/override-config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'detect', data: { content } })
			}), env);
			expect(detectRes.status).toBe(200);
			const detected = await detectRes.json();
			expect(detected.detectedFormat).toBe(sourceFmt);

			const saveRes = await appRouter.fetch(new Request('http://example.com/api/override-config', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: 'save', data: { content } })
			}), env);
			expect(saveRes.status).toBe(200);

			// 验证 7 种客户端输出均可正常生成
			const targets = [
				['clash', 'text/yaml'],
				['stash', 'text/yaml'],
				['shadowrocket', 'text/yaml'],
				['singbox', 'application/json'],
				['qx&part=rules', 'text/plain'],
				['loon', 'text/plain'],
				['surge', 'text/plain']
			];

			for (const [queryTarget, expectedMime] of targets) {
				const res = await appRouter.fetch(new Request(`http://example.com/clash/proxies/proxy_shared_1?target=${queryTarget}`), env);
				expect(res.status, `source=${sourceFmt} target=${queryTarget}`).toBe(200);
				expect(res.headers.get('Content-Type')).toContain(expectedMime);
				const body = await res.text();
				expect(body.length).toBeGreaterThan(50);

				if (queryTarget === 'singbox') {
					const parsed = JSON.parse(body);
					expect(Array.isArray(parsed.outbounds)).toBe(true);
					expect(parsed.route?.final).toBeTruthy();
				} else if (queryTarget === 'loon') {
					expect(body).toContain('[Proxy]');
					expect(body).toContain('[Proxy Group]');
					expect(body).toContain('[Rule]');
					expect(body).toContain('FINAL,');
				} else if (queryTarget === 'surge') {
					expect(body).toContain('[Proxy]');
					expect(body).toContain('[Proxy Group]');
					expect(body).toContain('[Rule]');
					expect(body).toContain('FINAL,');
				} else if (queryTarget === 'qx&part=rules') {
					expect(body).toContain('[policy]');
					expect(body).toContain('[filter_local]');
				}
			}
		}
	);
	it('rejects removed activeDetection action on /api/sub-collections', async () => {
		const res = await appRouter.fetch(new Request('http://example.com/api/sub-collections', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'activeDetection', data: { collectionId: 'sub_shared_1', results: [] } })
		}), env);
		expect(res.status).toBe(400);
	});
});

describe('public/index.html UX contract checks', () => {
	const html = readFileSync(resolve(process.cwd(), 'public/index.html'), 'utf8');

	it('removes duplicate copy-link buttons/cards, region selector, and server editor', () => {
		expect(html).not.toContain('currentCollectionLink');
		expect(html).not.toContain('currentSubCollectionLink');
		expect(html).not.toContain('collectionRegionSelect');
		expect(html).not.toContain('changeProxyServer');
		expect(html).not.toContain('copyCurrentCollectionLink');
		expect(html).not.toContain('copyCurrentSubCollectionLink');
		expect(html).not.toContain('data-action="copyCollectionLink"');
		expect(html).not.toContain('data-action="copySubCollectionLink"');
	});

	it('supports readonly-by-default expandable override editor and viewport-safe responsive import menu', () => {
		expect(html).toContain('id="toggleOverrideExpandBtn"');
		expect(html).toContain('function toggleOverrideEditorExpand(');
		expect(html).toContain('.override-editor-wrap.is-expanded');
		expect(html).toContain('id="overrideConfigEditor" class="override-editor" spellcheck="false" readonly aria-readonly="true"');
		expect(html).toContain('editor.readOnly = !nextExpanded');
		expect(html).toContain('.import-menu.is-sheet');
		expect(html).toContain('import-menu-list');
	});

	it('removes active detection from subscription collection modal and uses redesigned quota/expire display', () => {
		expect(html).not.toContain('currentCollectionActiveDetectionBtn');
		expect(html).not.toContain('activeDetectionForCurrentCollection');
		expect(html).toContain('sub-quota-card');
		expect(html).toContain('sub-quota-bar');
		expect(html).toContain('sub-expire-pill');
		expect(html).toContain('function parseExpireMeta(');
	});

	it('uses inline rename and styled dialog modals instead of native browser prompt()/confirm()', () => {
		expect(html).toContain('function startInlineRename(');
		expect(html).toContain('id="createCollectionModal"');
		expect(html).toContain('function openCreateCollectionModal(');
		expect(html).not.toMatch(/\bprompt\s*\(/);
		expect(html).not.toMatch(/\bconfirm\s*\(/);
		expect(html).not.toContain('function parseCollectionProxyInput(');
	});

	it('includes file import dropzone, override config tab, and all 7 export clients', () => {
		expect(html).toContain('id="proxyImportFileInput"');
		expect(html).toContain('id="override-config"');
		expect(html).toContain('id="overrideFileInput"');
		expect(html).toContain("id: 'loon'");
		expect(html).toContain("id: 'surge'");
		expect(html).toContain("id: 'stash'");
		expect(html).toContain("id: 'singbox'");
		expect(html).toContain("id: 'shadowrocket'");
		expect(html).toContain("id: 'qx-conf'");
	});
});
