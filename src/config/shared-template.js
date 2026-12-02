import { normalizeTarget, renderClientFormat, withGroupHealthCheck } from '../client-formats.js';
import { convertToYAML } from '../utils/yaml.js';
import { buildSubscriptionDNS } from './dns.js';
import { buildGlobalOptions } from './global-options.js';
import { buildRuleProviders } from './rule-providers.js';
import { buildRules } from './rules.js';
import { buildSubscriptionGroups } from './subscription-groups.js';

export const OVERRIDE_CONFIG_KV_KEY = 'global_override_config';

/**
 * 构建默认共享配置模板（不含具体 proxies），每次返回全新对象，
 * 供节点集合与订阅集合共用同一套策略、DNS、代理组与规则。
 */
export function buildDefaultTemplateConfig() {
	return {
		...buildGlobalOptions(),
		dns: buildSubscriptionDNS(),
		'proxy-groups': buildSubscriptionGroups(),
		'rule-providers': buildRuleProviders(),
		rules: buildRules('🚀 默认代理')
	};
}

/**
 * 从 KV 读取当前已保存的全局覆写记录；不存在或损坏时返回 null。
 */
export async function readStoredOverrideConfig(env) {
	try {
		const raw = await env?.CLASH_KV?.get(OVERRIDE_CONFIG_KV_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || !parsed.canonicalConfig || typeof parsed.canonicalConfig !== 'object') {
			return null;
		}
		return parsed;
	} catch {
		return null;
	}
}

/**
 * 加载当前生效的共享配置模板（优先使用已上传的全局覆写配置，否则使用内置默认配置）。
 * 返回全新深拷贝对象，避免跨请求污染。
 */
export async function loadActiveTemplateConfig(env) {
	const stored = await readStoredOverrideConfig(env);
	if (stored?.canonicalConfig) {
		return structuredClone(stored.canonicalConfig);
	}
	return buildDefaultTemplateConfig();
}

/**
 * 将共享配置模板与动态节点列表装配为最终配置响应。
 * 节点集合与订阅集合统一通过此入口渲染，确保更改一份配置即可二者同步生效。
 */
export async function assembleCollectionConfig({
	collectionName,
	proxies,
	env,
	target,
	extraHeaders = {},
	renderOptions = {}
}) {
	const template = await loadActiveTemplateConfig(env);
	const config = {};

	// 保持既定顶层属性顺序：全局选项 -> dns -> proxies -> proxy-groups -> rule-providers -> rules
	const reserved = new Set(['dns', 'proxies', 'proxy-groups', 'rule-providers', 'rules']);
	for (const [key, value] of Object.entries(template)) {
		if (!reserved.has(key)) config[key] = value;
	}
	if (template.dns !== undefined) config.dns = template.dns;
	config.proxies = proxies;
	config['proxy-groups'] = Array.isArray(template['proxy-groups']) ? template['proxy-groups'] : [];

	for (const group of config['proxy-groups']) {
		if (group && group['include-all']) {
			delete group['include-all'];
			group['include-all-proxies'] = true;
		}
	}

	if (template['rule-providers'] !== undefined) config['rule-providers'] = template['rule-providers'];
	if (template.rules !== undefined) config.rules = template.rules;

	withGroupHealthCheck(config['proxy-groups']);

	const resolvedTarget = normalizeTarget(target);
	if (resolvedTarget !== 'clash') {
		return renderClientFormat(resolvedTarget, collectionName, config, extraHeaders, renderOptions);
	}

	const yamlContent = convertToYAML(config);
	return new Response(yamlContent, {
		headers: {
			'Content-Type': 'text/yaml; charset=utf-8',
			'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(collectionName)}`,
			'profile-update-interval': '12',
			...extraHeaders
		}
	});
}
