import { describe, expect, it } from 'vitest';
import { toQuantumultXConfig } from '../src/client-formats.js';
import { buildProxyDNS } from '../src/config/dns.js';
import { buildGlobalOptions } from '../src/config/global-options.js';
import { buildProxyGroups } from '../src/config/proxy-groups.js';
import { buildRuleProviders } from '../src/config/rule-providers.js';
import { buildRules } from '../src/config/rules.js';
import appRouter from '../src/index.js';
import { makeEnv } from './fixtures/authorized-config.js';

function fullSyntheticConfig(proxies) {
	return {
		...buildGlobalOptions(),
		dns: buildProxyDNS(),
		proxies,
		'proxy-groups': buildProxyGroups(),
		'rule-providers': buildRuleProviders(),
		rules: buildRules('🚀 默认代理')
	};
}

describe('Quantumult X converter (src/qx-config.js)', () => {
	it('formats all supported protocols according to the official QX sample syntax and skips unsupported ones', () => {
		const certPin = 'a'.repeat(64);
		const proxies = [
			{ name: 'SS,Plain', type: 'ss', server: 'ss.example', port: 8388, cipher: '2022-blake3-aes-128-gcm', password: 'secret', 'udp-over-tcp-version': 2, udp: true },
			{ name: 'SS,Plain', type: 'ss', server: 'ss2.example', port: 443, cipher: 'aes-128-gcm', password: 'pwd', plugin: 'obfs', 'plugin-opts': { mode: 'tls', host: 'bing.com' } },
			{ name: 'SS V2Ray', type: 'ss', server: 'ss3.example', port: 443, cipher: 'aes-128-gcm', password: 'pwd', plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', tls: true, host: 'cdn.example', path: '/v2' } },
			{ name: 'SS ShadowTLS', type: 'ss', server: 'ss4.example', port: 443, cipher: 'aes-128-gcm', password: 'pwd', plugin: 'shadow-tls', 'plugin-opts': { host: 'x' } },
			{ name: 'SSR Node', type: 'ssr', server: 'ssr.example', port: 443, cipher: 'chacha20', password: 'pwd', protocol: 'auth_chain_b', 'protocol-param': 'def', obfs: 'tls1.2_ticket_fastauth', 'obfs-param': 'bing.com' },
			{ name: 'VMess Legacy', type: 'vmess', server: 'vm.example', port: 80, uuid: 'u1', cipher: 'auto', alterId: 64, network: 'ws', 'ws-opts': { path: '/ws', headers: { Host: 'vm.host' } } },
			{ name: 'VMess TLS', type: 'vmess', server: 'vm2.example', port: 443, uuid: 'u2', cipher: 'chacha20-ietf-poly1305', alterId: 0, tls: true, servername: 'sni.vm', fingerprint: certPin },
			{ name: 'VMess gRPC', type: 'vmess', server: 'vm3.example', port: 443, uuid: 'u3', cipher: 'auto', tls: true, network: 'grpc' },
			{ name: 'VLESS WSS', type: 'vless', server: 'vl.example', port: 443, uuid: 'u4', tls: true, network: 'ws', 'ws-opts': { path: '/vl', headers: { Host: 'vl.host' } }, 'skip-cert-verify': true },
			{ name: 'VLESS Reality', type: 'vless', server: 'vl2.example', port: 443, uuid: 'u5', tls: true, 'reality-opts': { 'public-key': 'pk' } },
			{ name: 'VLESS Vision', type: 'vless', server: 'vl3.example', port: 443, uuid: 'u6', tls: true, flow: 'xtls-rprx-vision' },
			{ name: 'Trojan TCP', type: 'trojan', server: '2001:db8::1', port: 443, password: 'tp', sni: 'tj.example' },
			{ name: 'Trojan WS', type: 'trojan', server: 'tj2.example', port: 443, password: 'tp2', sni: 'tj2.sni', network: 'ws', 'ws-opts': { path: '/tj', headers: { Host: 'tj2.host' } } },
			{ name: 'HTTP TLS', type: 'http', server: 'http.example', port: 443, username: 'u', password: 'p', tls: true, sni: 'http.sni' },
			{ name: 'SOCKS5', type: 'socks5', server: 'socks.example', port: 1080, username: 'su', password: 'sp' },
			{ name: 'AnyTLS Node', type: 'anytls', server: 'any.example', port: 443, password: 'ap', sni: 'any.sni', 'skip-cert-verify': false },
			{ name: 'Hysteria2', type: 'hysteria2', server: 'hy.example', port: 443, password: 'hp' }
		];

		const result = toQuantumultXConfig('ProtocolTest', fullSyntheticConfig(proxies), { part: 'servers' });
		const lines = result.text.trim().split('\n');

		expect(result.skipped).toEqual(['SS ShadowTLS', 'VMess gRPC', 'VLESS Reality', 'VLESS Vision', 'Hysteria2']);
		expect(lines).toHaveLength(12);
		// 逗号清洗与重名去重
		expect(lines[0]).toContain('shadowsocks=ss.example:8388, method=2022-blake3-aes-128-gcm, password=secret, udp-over-tcp=sp.v2');
		expect(lines[0]).toMatch(/tag=SS Plain$/);
		expect(lines[1]).toContain('obfs=tls, obfs-host=bing.com');
		expect(lines[1]).toMatch(/tag=SS Plain 2$/);
		expect(lines[2]).toContain('obfs=wss, obfs-host=cdn.example, obfs-uri=/v2, tls-verification=true');
		// SSR 使用 ssr-protocol / ssr-protocol-param 而非错误的 protocol / protocol-param
		expect(lines[3]).toContain('ssr-protocol=auth_chain_b, ssr-protocol-param=def, obfs=tls1.2_ticket_fastauth, obfs-host=bing.com');
		// VMess 非 0 alterId -> aead=false；TLS 走 obfs=over-tls + tls-verification + 指纹
		expect(lines[4]).toContain('vmess=vm.example:80, method=none, password=u1, obfs=ws, obfs-host=vm.host, obfs-uri=/ws, aead=false');
		expect(lines[5]).toContain(`obfs=over-tls, obfs-host=sni.vm, tls-verification=true, tls-cert-sha256=${certPin}`);
		// VLESS 跳过校验使用 tls-verification=false（不是无效的 tls-verify）
		expect(lines[6]).toContain('vless=vl.example:443, method=none, password=u4, obfs=wss, obfs-host=vl.host, obfs-uri=/vl, tls-verification=false');
		expect(lines[6]).not.toContain('tls-verify=');
		// Trojan IPv6 加方括号；Trojan WS 按官方规范不叠加 over-tls / tls-host
		expect(lines[7]).toContain('trojan=[2001:db8::1]:443, password=tp, over-tls=true, tls-host=tj.example, tls-verification=true');
		expect(lines[8]).toContain('trojan=tj2.example:443, password=tp2, obfs=wss, obfs-host=tj2.host, obfs-uri=/tj, tls-verification=true');
		expect(lines[8]).not.toContain('over-tls=true');
		expect(lines[9]).toContain('http=http.example:443, username=u, password=p, over-tls=true, tls-host=http.sni, tls-verification=true');
		expect(lines[10]).toContain('socks5=socks.example:1080, username=su, password=sp');
		expect(lines[11]).toBe('anytls=any.example:443, password=ap, over-tls=true, tls-host=any.sni, tls-verification=true, tag=AnyTLS Node');
	});

	it('generates complete local-mode QX config with explicit node candidates, DNS, general, filter_remote and filter_local', () => {
		const proxies = [
			{ name: '🇭🇰 香港 01', type: 'trojan', server: 'hk.example', port: 443, password: 'p', sni: 'hk.example' },
			{ name: '🇯🇵 日本 01', type: 'ss', server: 'jp.example', port: 8388, cipher: 'aes-128-gcm', password: 'p' },
			{ name: '🇺🇸 美国 01', type: 'vmess', server: 'us.example', port: 443, uuid: 'u', cipher: 'auto', tls: true },
			{ name: '剩余流量：99 GB', type: 'ss', server: 'junk.example', port: 8388, cipher: 'aes-128-gcm', password: 'p' }
		];

		const result = toQuantumultXConfig('LocalDemo', fullSyntheticConfig(proxies), { part: 'rules' });
		expect(result.text).toContain('[general]');
		expect(result.text).toContain('[dns]');
		expect(result.text).toContain('doh-server = https://223.5.5.5/dns-query, https://1.12.12.12/dns-query');
		expect(result.text).not.toContain('doh-server = /*.yfjc.xyz/');
		// 源配置 ipv6=true，不应输出 no-ipv6
		expect(result.text).not.toContain('\nno-ipv6\n');
		// SVG 图标不能传给 QX img-url
		expect(result.text).not.toContain('.svg');
		// 地区组应显式展开匹配节点，并过滤垃圾信息节点
		expect(result.text).toContain('static = 🇭🇰 香港节点, 🇭🇰 香港 01');
		expect(result.text).toContain('url-latency-benchmark = ♻️ 自动选择, 🇭🇰 香港 01, 🇯🇵 日本 01, 🇺🇸 美国 01, check-interval=300, tolerance=80, alive-checking=false');
		expect(result.text).not.toContain('url-latency-benchmark = ♻️ 自动选择, 剩余流量');
		// 无匹配节点的地区组自动降级为 static + proxy/direct，避免空策略
		expect(result.text).toContain('static = 🇰🇷 韩国节点, proxy, direct');
		expect(result.text).toContain('static = ♻️ 韩国自动, proxy, direct');
		// [filter_remote] 包含所有映射的 QX 规则集，且去重
		expect(result.text).toContain('Google/Google.list, tag=Google, force-policy=Google');
		expect(result.text).toContain('AWAvenue-Ads-Rule-QuantumultX.list, tag=AWAvenue Ads, force-policy=reject');
		expect(result.text).toContain('Oracle/Oracle.list, tag=Oracle, force-policy=Oracle服务');
		expect(result.text).toContain('ChinaMax/ChinaMax.list, tag=ChinaMax, force-policy=direct');
		expect(result.text).toContain('ChinaIPs/ChinaIPs.list, tag=ChinaIPs, force-policy=direct');
		expect(result.remoteRuleCount).toBe(16);
		// [filter_local] 保留关键顺序：googleapis.cn 在 cn 之前，结尾是 final
		const googleCnIdx = result.text.indexOf('host-suffix, googleapis.cn, Google');
		const cnIdx = result.text.indexOf('host-suffix, cn, direct');
		expect(googleCnIdx).toBeGreaterThan(0);
		expect(cnIdx).toBeGreaterThan(googleCnIdx);
		expect(result.text).toContain('final, 🚀 默认代理');
	});

	it('generates remote-mode QX config with [server_remote] and server-tag-regex policies via API query params', async () => {
		const remoteUrl = 'https://remote-sub.example/download/nodes?target=QX';
		const reqUrl = `https://clashsub.example/clash/proxies/proxy_fixture?target=qx&part=rules&remote=${encodeURIComponent(remoteUrl)}&remote_tag=Cloudflare`;
		const response = await appRouter.fetch(new Request(reqUrl), makeEnv(), {});
		expect(response.status).toBe(200);
		expect(response.headers.get('content-disposition')).toContain('.conf');
		const body = await response.text();

		expect(body).toContain('running_mode_trigger = filter, filter');
		expect(body).toContain('[server_remote]');
		expect(body).toContain(`${remoteUrl}, tag=Cloudflare, update-interval=86400, opt-parser=false, enabled=true`);
		// remote 模式使用 resource-tag-regex + server-tag-regex，不把本地节点写入 [server_local]
		expect(body).not.toContain('shadowsocks=us.example:8443');
		expect(body).toContain('static = 🌐 全部节点, resource-tag-regex=^Cloudflare$, server-tag-regex=');
		expect(body).toContain('url-latency-benchmark = ♻️ 香港自动, resource-tag-regex=^Cloudflare$, server-tag-regex=');
		expect(body).toContain('url-latency-benchmark = ♻️ 自动选择, resource-tag-regex=^Cloudflare$, server-tag-regex=');
	});
});
