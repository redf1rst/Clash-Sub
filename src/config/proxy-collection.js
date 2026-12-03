import { getProxyCollections } from '../collections/proxies.js';
import { sortProxiesByRegion } from '../utils/regions.js';
import { assembleCollectionConfig } from './shared-template.js';

// 生成特定节点集合的配置（与订阅集合共用同一份全局配置模板）
async function generateProxyCollectionConfig(collectionId, env, target, part, tun, profile, remote, remoteTag) {
	try {
		const collections = await getProxyCollections(env);
		const collection = collections.find(c => c.id === collectionId);

		if (!collection) {
			return new Response('节点集合不存在', { status: 404 });
		}

		const proxies = [...collection.proxies];

		if (proxies.length === 0) {
			return new Response('节点集合为空', { status: 400 });
		}

		// 未手动排序时沿用原有地区排序；用户在 UI 手动排序后按自定义顺序输出
		if (collection.customOrder !== true) {
			sortProxiesByRegion(proxies);
		}

		return await assembleCollectionConfig({
			collectionName: collection.name,
			proxies,
			env,
			target,
			extraHeaders: {},
			renderOptions: { part, tun: tun === '1' || tun === 'true', profile, remote, remoteTag }
		});
	} catch (error) {
		return new Response('生成配置失败', { status: 500 });
	}
}

export { generateProxyCollectionConfig };
