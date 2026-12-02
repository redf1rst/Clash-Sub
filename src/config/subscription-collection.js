import { getSubCollections } from '../collections/subscriptions.js';
import { generateSimpleProviderName, MAX_INLINE_PROXIES, refreshSubscriptionProxies } from '../subscriptions/cache.js';
import { assembleCollectionConfig } from './shared-template.js';

// 生成特定订阅集合的配置（与节点集合共用同一份全局配置模板）
async function generateSubCollectionConfig(collectionId, env, target, part, tun, profile, remote, remoteTag) {
	try {
		const collections = await getSubCollections(env);
		const collection = collections.find(c => c.id === collectionId);

		if (!collection) {
			return new Response('订阅集合不存在', { status: 404 });
		}

		const subscriptions = collection.subscriptions;
		const subscriptionNames = collection.subscriptionNames;

		if (subscriptions.length === 0) {
			return new Response('订阅集合为空', { status: 400 });
		}

		// 对订阅进行排序
		const subscriptionPairs = subscriptions.map((url, index) => ({
			url: url,
			name: subscriptionNames[index] || `provider${index + 1}`,
			index: index
		}));

		subscriptionPairs.sort((a, b) => {
			const extractBaseName = (fullName) => {
				const baseNameMatch = fullName.match(/^([^[\(]+?)(?:\s*\[.*?\])?(?:\s*\(.*?\))?$/);
				return baseNameMatch ? baseNameMatch[1].trim() : fullName;
			};

			const baseNameA = extractBaseName(a.name);
			const baseNameB = extractBaseName(b.name);

			const matchA = baseNameA.match(/^订阅(\d{2})$/);
			const matchB = baseNameB.match(/^订阅(\d{2})$/);

			if (matchA && matchB) {
				const numberA = parseInt(matchA[1]);
				const numberB = parseInt(matchB[1]);
				return numberA - numberB;
			}

			return baseNameA.localeCompare(baseNameB);
		});

		// 每次客户端更新配置时刷新来源订阅，并将节点内联到顶层 proxies。
		const providerNames = [];
		const usedProviderNames = [];
		for (const pair of subscriptionPairs) {
			const baseName = (pair.name || '')
				.replace(/\s*\[.*?\]/g, '')
				.replace(/\s*\(.*?到期\)/g, '')
				.trim();
			const providerName = generateSimpleProviderName(baseName, usedProviderNames);
			providerNames.push(providerName);
			usedProviderNames.push(providerName);
		}

		const refreshSummary = await refreshSubscriptionProxies(
			collectionId,
			subscriptionPairs,
			providerNames,
			env,
			collection.enablePrefix !== false
		);

		if (refreshSummary.truncated) {
			return new Response(`代理总数超过 ${MAX_INLINE_PROXIES} 个配置上限。`, { status: 413 });
		}
		if (refreshSummary.proxies.length === 0) {
			return new Response('暂未能从这些订阅中解析到可用节点，请稍后重试。', { status: 502 });
		}

		return await assembleCollectionConfig({
			collectionName: collection.name,
			proxies: refreshSummary.proxies,
			env,
			target,
			extraHeaders: {
				'X-ClashSub-Proxy-Count': String(refreshSummary.proxies.length),
				'X-ClashSub-Source-Refreshed': String(refreshSummary.refreshed),
				'X-ClashSub-Source-Cache-Hit': String(refreshSummary.cacheHits),
				'X-ClashSub-Source-Failed': String(refreshSummary.failures),
				'X-ClashSub-Proxies-Truncated': String(refreshSummary.truncated)
			},
			renderOptions: { part, tun: tun === '1' || tun === 'true', profile, remote, remoteTag }
		});
	} catch (error) {
		return new Response('生成配置失败', { status: 500 });
	}
}

export { generateSubCollectionConfig };
