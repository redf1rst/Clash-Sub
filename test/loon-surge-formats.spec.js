import { describe, expect, it } from 'vitest';
import { toLoonConfig } from '../src/formats/loon-config.js';
import { toSurgeConfig } from '../src/formats/surge-config.js';
import { buildDefaultTemplateConfig } from '../src/config/shared-template.js';

function makeSampleConfig() {
	const template = buildDefaultTemplateConfig();
	return {
		...template,
		proxies: [
			{
				name: '🇭🇰 香港 01',
				type: 'ss',
				server: 'hk.example.com',
				port: 8388,
				cipher: 'aes-256-gcm',
				password: 'ss-password',
				plugin: 'obfs',
				'plugin-opts': { mode: 'http', host: 'bing.com' },
				udp: true
			},
			{
				name: '🇺🇸 美国 01',
				type: 'vless',
				server: 'us.example.com',
				port: 443,
				uuid: '11111111-1111-1111-1111-111111111111',
				flow: 'xtls-rprx-vision',
				tls: true,
				servername: 'www.microsoft.com',
				'client-fingerprint': 'chrome',
				'reality-opts': { 'public-key': 'pub-key-abc', 'short-id': '1234' },
				udp: true
			},
			{
				name: '🇯🇵 日本 01',
				type: 'hysteria2',
				server: 'jp.example.com',
				port: 8443,
				password: 'hy2-password',
				sni: 'jp.example.com',
				obfs: 'salamander',
				'obfs-password': 'sal-password',
				down: '200 Mbps',
				udp: true
			},
			{
				name: '🇸🇬 新加坡 WG',
				type: 'wireguard',
				server: 'sg-wg.example.com',
				port: 51820,
				ip: '172.16.0.2',
				'private-key': 'priv-key',
				'public-key': 'pub-key',
				mtu: 1280,
				udp: true
			},
			{
				name: '剩余流量：100GB',
				type: 'ss',
				server: '127.0.0.1',
				port: 80,
				cipher: 'aes-128-gcm',
				password: 'junk'
			}
		]
	};
}

describe('Loon and Surge output format converters', () => {
	it('renders Loon config with [General], [Proxy], [Proxy Group], [Remote Rule], [Rule] and filters junk nodes', () => {
		const res = toLoonConfig('DemoLoon', makeSampleConfig());
		expect(res.proxyCount).toBe(4);
		expect(res.skipped).toEqual(['剩余流量：100GB']);

		expect(res.text).toContain('[General]');
		expect(res.text).toContain('[Proxy]');
		expect(res.text).toContain('🇭🇰 香港 01 = Shadowsocks, hk.example.com, 8388, aes-256-gcm, "ss-password", obfs-name=http, obfs-host=bing.com, udp=true');
		expect(res.text).toContain('🇺🇸 美国 01 = VLESS, us.example.com, 443, "11111111-1111-1111-1111-111111111111"');
		expect(res.text).toContain('public-key="pub-key-abc"');
		expect(res.text).toContain('🇯🇵 日本 01 = Hysteria2, jp.example.com, 8443, "hy2-password", sni=jp.example.com, salamander-password=sal-password, download-bandwidth=200, udp=true');
		expect(res.text).toContain('[Proxy Group]');
		expect(res.text).toContain('🚀 默认代理 = select');
		expect(res.text).toContain('[Remote Rule]');
		expect(res.text).toContain('[Rule]');
		expect(res.text).toContain('FINAL,🚀 默认代理');
		expect(res.text).not.toContain('剩余流量');
	});

	it('renders Surge config with [General], [Proxy], [WireGuard], [Proxy Group], [Rule] and skips unsupported VLESS & junk nodes', () => {
		const res = toSurgeConfig('DemoSurge', makeSampleConfig());
		expect(res.proxyCount).toBe(3);
		expect(res.skipped).toContain('🇺🇸 美国 01');
		expect(res.skipped).toContain('剩余流量：100GB');

		expect(res.text).toContain('[General]');
		expect(res.text).toContain('[Proxy]');
		expect(res.text).toContain('🇭🇰 香港 01 = ss, hk.example.com, 8388, encrypt-method=aes-256-gcm, password=ss-password, obfs=http, obfs-host=bing.com, udp-relay=true');
		expect(res.text).toContain('🇯🇵 日本 01 = hysteria2, jp.example.com, 8443, password=hy2-password, sni=jp.example.com, download-bandwidth=200');
		expect(res.text).toContain('🇸🇬 新加坡 WG = wireguard, section-name=WG_1');
		expect(res.text).toContain('[WireGuard WG_1]');
		expect(res.text).toContain('private-key = priv-key');
		expect(res.text).toContain('[Proxy Group]');
		expect(res.text).toContain('[Rule]');
		expect(res.text).toContain('RULE-SET,LAN,DIRECT');
		expect(res.text).toContain('FINAL,🚀 默认代理');
	});
});
