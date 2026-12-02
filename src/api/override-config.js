import {
	buildDefaultTemplateConfig,
	OVERRIDE_CONFIG_KV_KEY,
	readStoredOverrideConfig
} from '../config/shared-template.js';
import { getFormatLabel } from '../formats/detect.js';
import { parseOverrideConfig } from '../formats/override-parser.js';
import { convertToYAML } from '../utils/yaml.js';

function jsonResponse(payload, status = 200) {
	return new Response(JSON.stringify(payload), {
		status,
		headers: { 'Content-Type': 'application/json' }
	});
}

function summarizeConfig(config) {
	return {
		proxyGroups: Array.isArray(config?.['proxy-groups']) ? config['proxy-groups'].length : 0,
		rules: Array.isArray(config?.rules) ? config.rules.length : 0,
		ruleProviders: config?.['rule-providers'] && typeof config['rule-providers'] === 'object'
			? Object.keys(config['rule-providers']).length
			: 0
	};
}

export async function handleOverrideConfigAPI(request, env) {
	const method = request.method;

	if (method === 'GET') {
		const defaultTemplate = buildDefaultTemplateConfig();
		const defaultContent = convertToYAML(defaultTemplate);
		const stored = await readStoredOverrideConfig(env);

		if (stored) {
			return jsonResponse({
				isCustom: true,
				sourceFormat: stored.sourceFormat || 'mihomo',
				formatLabel: getFormatLabel(stored.sourceFormat || 'mihomo'),
				rawContent: stored.rawContent || convertToYAML(stored.canonicalConfig),
				defaultContent,
				filename: stored.filename || null,
				warnings: Array.isArray(stored.warnings) ? stored.warnings : [],
				summary: summarizeConfig(stored.canonicalConfig),
				updatedAt: stored.updatedAt || null
			});
		}

		return jsonResponse({
			isCustom: false,
			sourceFormat: 'mihomo',
			formatLabel: getFormatLabel('mihomo'),
			rawContent: defaultContent,
			defaultContent,
			filename: null,
			warnings: [],
			summary: summarizeConfig(defaultTemplate),
			updatedAt: null
		});
	}

	if (method === 'POST') {
		let body;
		try {
			body = await request.json();
		} catch {
			return jsonResponse({ error: '请求 JSON 格式无效' }, 400);
		}

		const action = body?.action;
		const data = body?.data && typeof body.data === 'object' ? body.data : body;

		if (action === 'reset') {
			try {
				if (typeof env?.CLASH_KV?.delete === 'function') {
					await env.CLASH_KV.delete(OVERRIDE_CONFIG_KV_KEY);
				} else {
					await env?.CLASH_KV?.put(OVERRIDE_CONFIG_KV_KEY, '');
				}
				const defaultTemplate = buildDefaultTemplateConfig();
				return jsonResponse({
					success: true,
					message: '已恢复默认配置，所有节点集合与订阅集合已同步生效',
					defaultContent: convertToYAML(defaultTemplate),
					summary: summarizeConfig(defaultTemplate)
				});
			} catch {
				return jsonResponse({ error: '恢复默认配置失败' }, 500);
			}
		}

		if (action === 'detect' || action === 'save') {
			const content = typeof data?.content === 'string' ? data.content : '';
			const filename = typeof data?.filename === 'string' ? data.filename : '';
			const formatHint = typeof data?.format === 'string' ? data.format : '';

			try {
				const defaultTemplate = buildDefaultTemplateConfig();
				const parsed = parseOverrideConfig(content, {
					filename,
					formatHint,
					defaultTemplate
				});

				if (action === 'detect') {
					return jsonResponse({
						success: true,
						detectedFormat: parsed.detectedFormat,
						formatLabel: parsed.formatLabel,
						summary: parsed.summary,
						warnings: parsed.warnings
					});
				}

				const record = {
					sourceFormat: parsed.detectedFormat,
					rawContent: content,
					canonicalConfig: parsed.canonicalConfig,
					filename: filename || null,
					warnings: parsed.warnings,
					updatedAt: Date.now()
				};

				await env?.CLASH_KV?.put(OVERRIDE_CONFIG_KV_KEY, JSON.stringify(record));

				return jsonResponse({
					success: true,
					message: `已保存并应用 ${parsed.formatLabel} 覆写配置，节点集合与订阅集合已同步生效`,
					detectedFormat: parsed.detectedFormat,
					formatLabel: parsed.formatLabel,
					summary: parsed.summary,
					warnings: parsed.warnings,
					updatedAt: record.updatedAt
				});
			} catch (error) {
				return jsonResponse({ error: error.message || '覆写配置解析失败' }, 400);
			}
		}

		return new Response('Invalid action', { status: 400 });
	}

	return new Response('Method not allowed', { status: 405 });
}
