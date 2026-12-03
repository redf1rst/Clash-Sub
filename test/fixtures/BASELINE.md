# 配置响应回归基线

[响应基线](<authorized-config-baseline.json>) 包含两类集合的 37 组固定响应，检查完整正文 SHA256、字节数、状态码和全部响应头。

## 历史来源

原始基线在规则调整后、入口模块化前捕获，文件 SHA256 为 `064b26a74f60dc36a03b035d462c728216b64f04380db6a3617e98d244b28dc0`。

此前用户授权删除 DNS 上游地址中的 `#disable-ipv6=true`。先验证修改前的 37 组响应与原始基线一致，再只对旧正文中的这两个完整 DNS 地址移除后缀，计算新期望值。实现经逐字节对比通过后才更新基线：16 组正文变化，21 组保持不变，全部状态码和响应头不变。该版文件 SHA256 为 `89ed2f8c10952aed6fd4e5f654473c1b929e6a8ab60296d7d83af3279b276c04`。

## 早期策略同步（2026-11-27）

用户授权将最新 YAML 的非节点策略同步到两类集合。独立期望来自已移除整个 `proxies` 段、展开 YAML 合并锚点并仅保留策略字段的 [源配置 fixture](<latest-config.json>)：全局选项、DNS、23 个组、19 个提供者和 32 条规则；不包含真实节点、凭据或辅助锚点键。

更新前先捕获当时实现的 37 组完整响应，发现其中 24 组正文与更早的历史基线已经不同。差异可由两条旧规则解释：历史基线仍含 `DOMAIN-SUFFIX,elysia.h-e.top,DIRECT` 和 `DOMAIN-SUFFIX,b4u.qzz.io,DIRECT`，更新前代码已移除。只把这两条规则插回更新前配置并沿用各 target 的渲染路径，即可重现全部历史指纹；状态码和响应头没有差异。这些是后续配置调整之前已存在的变化。

随后使用源配置 fixture 和更新前捕获的合成节点组装期望配置，未调用修改后的配置工厂。各 target 沿用现有序列化/转换器，并明确应用本次广告规则别名与 Stash 悬空 DNS 引用过滤。将独立推导结果与当时实现的全部响应逐字节比较，通过后才更新基线：24 组正文变化、13 组正文不变，全部状态码和响应头不变。没有直接把实现输出当作新期望值。该版基线文件 SHA256 为 `92f2004189dd00017114fc07130aabaaafaa8b0e511d2c2357ffcf74ef320df6`。

## 代理组与规则提供者更新（2026-11-28）

用户授权将手动区域选择按美国、日本、新加坡、台湾、香港、韩国排序，新增这些手动组选项和 `🌐 全部节点` 至 Linux DO、Microsoft、Apple 服务，将 Linux DO 移至 Netflix 前，将六个手动组紧邻 `♻️ 自动选择`，并把规则提供者代理切换为 `♻️ 自动选择`。保留现有自动选择组配置及其他组的选择顺序；`geolocation-!cn` 经核对有效，未改动。

37 组新期望由 [源配置 fixture](<latest-config.json>)、固定合成代理与订阅输入，以及现有 target 转换器独立生成；没有捕获当前 Worker 响应作为期望。保留固定错误响应条目，状态码和响应头按原记录核验；更新后的基线与本地 Worker 完整矩阵逐项比对通过。该版基线文件 SHA256 为 `6c3f1f5ece43b563ebf01f27d00d5873a3d3ddc59db9fcc36ea639abf913e08a`。

## GitHub 代理路由修复（2026-11-28）

用户反馈 `github.com` 被 `cn_domain,DIRECT` 提前匹配，授权将 GitHub 及相关域名显式路由至 `🚀 默认代理`，并保持这些规则位于 `cn_domain` 直连规则之前。

基线使用固定合成节点、订阅输入、现有配置工厂和 target 转换器独立推导；受规则顺序/正文变化影响的成功响应全部重新计算，错误响应、状态码和响应头按既有记录保留并核验；37 组矩阵逐项比对通过。随后用户将 8 条 GitHub 规则顺位调整至 `paypal_domain` 之后、`microsoft_domain` 之前（仍早于 `cn_domain,DIRECT`），24 组受规则顺序影响的成功响应正文长度、状态码与全部响应头均未变化，仅 SHA256 随顺位更新。该版基线文件 SHA256 为 `a054e8e348af751b7f023a6733306c40f32c02a79d3bc058e6561622c49e9dcc`。

## Google Play API 路由修复（2026-11-29）

用户反馈 `services.googleapi.cn` 在全局代理关闭时被 `.cn` 直连规则截走，导致 Google Play 下载卡住。经核对固定版本的 MetaCubeX `cn`、`gfw`、`geolocation-!cn` 数据，新增 `services.googleapi.cn` 精确代理规则，并新增 `googleapis.cn` 后缀代理规则以覆盖 `services.googleapis.cn`；两条规则均位于 `cn_domain,DIRECT` 之前。`xn--ngstr-lra8j.com`、`googlevideo.com`、`gvt1.com` 和 `gvt2.com` 已由现有代理规则集覆盖，因此未扩大补丁范围。

使用固定合成节点、订阅输入和各 target 转换器逐项核对响应；24 组成功响应因规则正文变化更新字节数与 SHA256，未变化的响应以及全部状态码、响应头保持原记录。错误响应与不包含规则正文的输出未更新。

## Google 与 DeepSeek 策略分组（2026-11-30）

用户授权新增 `Google`、`DeepSeek` 选择组，并将前部组顺序调整为默认代理、全部节点、Google、Linux DO、DeepSeek、AI、Microsoft、Apple、Netflix、TikTok、Spotify、PayPal；其余组及原组选项保持不变。Google 默认使用 `🚀 默认代理`，DeepSeek 默认 `DIRECT`。新增 MetaCubeX `google_domain` MRS 提供者，并把 Google 域名、Google IP、`deepseek.com` 三条规则置于最前；原 `google_ip` 兜底删除。`services.googleapi.cn` 精确规则与 `googleapis.cn` 后缀规则保留原位置，目标改为 `Google`。源配置现含 25 个组、20 个提供者、44 条规则。

更新之前，以当时的 [源配置 fixture](<latest-config.json>)（SHA256 `0544d95ba0894afdb775ed0bcab274ac59262e013b9fafca3c46dbcc40e0a19d`）、[固定合成输入](<authorized-config.js>) 及未修改的订阅解码器、URI 解析器、target 转换器和 YAML 序列化器独立重建全部 37 组响应，状态码、全部响应头、UTF-8 字节数和 SHA256 均与旧基线逐项相等；旧基线文件 SHA256 为 `a054e8e348af751b7f023a6733306c40f32c02a79d3bc058e6561622c49e9dcc`。推导过程没有导入配置工厂、集合生成器、缓存实现或路由，也没有联网。

独立组装时固定节点集合为 US、JP、TW、HK 顺序；订阅来源按 Hong Kong、Japan 排序，解码固定正文后显式添加前缀和全局重名后缀，再沿用现有健康检查与转换/序列化。刷新与缓存回退的来源计数头分别显式构造；五个错误响应由固定中文正文、状态码与原生 `Response` 重新计算，未直接复制旧指纹。先完成旧版 37/37 验证，再仅应用上述授权差异，独立推导新版全部 37 组期望。

新版有 24 组正文变化，13 组完全不变：三个 sing-box minimal 输出、五个 QX 纯节点/别名输出及五个错误响应均保持原值；全部 37 组状态码和完整响应头均不变。实现响应仅用于随后验证已经推导完成的期望，没有作为新期望的数据来源。新版源配置 SHA256 为 `6176ada9ce2f8b393b24d783618cbe9727e071ebc64837c06c6f57d91944a969`，响应基线文件 SHA256 为 `e821145af2219426468bd9689293aa0188eebc1feef62c4f23e3a094b8532339`。

随后用户确认移除冗余的 `DOMAIN,services.googleapi.cn,Google`（保留 `DOMAIN-SUFFIX,googleapis.cn,Google`），规则数调整为 43 条。经独立推导先 32/32 复现上一版成功响应，再仅删除该条规则重新推导全部 37 组响应：24 组受规则正文影响的成功响应更新字节数与 SHA256，13 组（sing-box minimal、QX 纯节点/别名及 5 组错误响应）完全不变，全部 37 组状态码和响应头不变。该版源配置 SHA256 为 `b420de4fae3781066e06bce2237373a31644477bebddb85c68f748661810d4d2`，响应基线文件 SHA256 为 `94dae60e87ed72a0045a87eae21d6fa828eb0a4d6bb563114eaf12f8e05dc885`。

## Google 与 Linux DO 策略组补充地区自动选项（2026-12-01）

用户授权为 `Google` 与 `Linux DO` 选择组在 `DIRECT` 之前按序添加 `♻️ 美国自动`、`♻️ 日本自动`、`♻️ 新加坡自动`、`♻️ 台湾自动`、`♻️ 韩国自动`，其余组、规则提供者及 43 条规则不变。独立推导先 37/37 逐项复现上一版响应基线，再仅对两组的 `proxies` 应用该增量重新推导全部 37 组响应：24 组成功响应更新字节数与 SHA256，13 组（三个 sing-box minimal、五个 QX 纯节点/别名及五个错误响应）完全不变，全部 37 组状态码和响应头不变。当前源配置 SHA256 为 `b058dcec15de36053d5b41277ea0764a9f8a69ff4c2fb7da95cd661b7c70a705`，该版响应基线文件 SHA256 为 `cafcec393458cafaca31cac509ba1b0694909ba919078391710c91cf94c6ff22`。

## Quantumult X 转写完善（2026-12-01）

用户授权参照官方 Quantumult X 示例配置重构 QX 转写服务（[src/qx-config.js](<../../src/qx-config.js>)）：修正节点行语法（IPv6 方括号、`tls-verification`、VMess/VLESS `obfs=over-tls` 与 `aead=false`、Trojan WS `obfs=wss`、SSR `ssr-protocol`、SS 插件与 UOT、AnyTLS）、新增 `[general]` / `[dns]` / `[server_remote]` / `[filter_remote]` 段落、保留策略组原名并按本地模式显式展开节点（或通过 `remote` 参数切换 `server_remote` + `server-tag-regex` 模式），以及将 mihomo `RULE-SET` 降级映射为已校验的 QX 远程列表并内联私网规则。

本次仅更新 7 组 Quantumult X 响应基线（`proxies/qx-servers`、`proxies/qx-rules`、`proxies/qx-alias-default-part`、`submerge/qx-servers`、`submerge/qx-rules`、`submerge/qx-alias-default-part`、`submerge/no-prefix/qx-servers`）；随后按用户要求在 `[general]` 补入 `running_mode_trigger = filter, filter`（同步更新 `proxies/qx-rules` 与 `submerge/qx-rules`）。其余 30 组响应（Clash、Stash、Shadowrocket、sing-box、未知 target 回退、缓存回退与 5 组错误响应）及全部 37 组状态码和响应头完全保持不变。该版响应基线文件 SHA256 为 `8d85854c65029ab8fad9e36247f7e943d5f17773bc2534019382396867034d7e`。

## Google 规则顺位调整（2026-12-01）

用户授权将 `RULE-SET,google_domain,Google` 与 `RULE-SET,google_ip,Google,no-resolve` 从规则列表头部移至 `RULE-SET,advertising_ads,REJECT` 与 `RULE-SET,ai,AI服务` 之间，其余策略组、规则提供者及规则内容不变（仍为 25 组、20 提供者、43 条规则）。独立推导先 37/37 逐项复现上一版响应基线，再仅应用该规则顺位调整重新推导全部 37 组响应：24 组受规则顺序影响的成功响应正文长度不变、仅 SHA256 更新，13 组（三个 sing-box minimal、五个 QX 纯节点/别名及五个错误响应）完全不变，全部 37 组状态码和响应头不变。该版源配置 SHA256 为 `4f520c9c11270b07830155245fbad9f4f024438b7bcc9bf6f161b89440d58520`，响应基线文件 SHA256 为 `202c8343a8a34e94d0f040088b693850713b29c3a5dc0033fc2766d4f5dd2fc1`。

随后用户更新配置：从 DNS `nameserver-policy` 中移除 `+.yfjc.xyz`，并将 `DOMAIN-SUFFIX,deepseek.com,DeepSeek` 从规则列表首位调整至 `DOMAIN-SUFFIX,idcflare.com,Linux DO` 之后（仍为 25 组、20 提供者、43 条规则）。独立推导先 32/32 逐项复现上一版成功响应，再仅应用上述两处差异重新推导全部 37 组响应：24 组成功响应更新字节数/SHA256，13 组（三个 sing-box minimal、五个 QX 纯节点/别名及五个错误响应）完全不变，全部 37 组状态码和响应头不变。该版源配置 SHA256 为 `8406cbe48dc38c79bd16bc402f418a9950e1ea3fb73c910e1d64559a8e787d16`，响应基线文件 SHA256 为 `bb82ea17e55e7f06f2dcfd0f92787fd993cee4d5c99b4bf1126bb2ff935cb908`。

## 业务策略组自动选项补齐与顺位调整（2026-12-03）

用户更新 [subscription-groups.js](<../../src/config/subscription-groups.js>)：`Google`、`Linux DO`、`微软服务`、`苹果服务` 补入 `♻️ 自动选择` 与六个地区自动组（`微软服务` 移除 `AI服务` 嵌套引用）；`AI服务` 补入 `♻️ 自动选择` 与 `♻️ 香港自动`；`Netflix` 与 `TikTok` 将 `🚀 默认代理` 移至首位并补入 `♻️ 自动选择`；`Spotify` 在 `🚀 默认代理` 后补入 `♻️ 自动选择`（仍为 25 组、20 提供者、43 条规则）。独立推导先 32/32 复现上一版成功响应，再仅应用上述策略组变更重新推导全部 37 组响应：24 组成功响应更新字节数与 SHA256，13 组（三个 sing-box minimal、五个 QX 纯节点/别名及五个错误响应）完全不变，全部 37 组状态码和响应头不变。该版源配置 SHA256 为 `837a0958f7bab6080526537b7203c5a3c3c9756f981d4591e103d2d6ffa3ebc6`，该版响应基线文件 SHA256 为 `92da8dab102b6978f644e5c902ee8d5a2dd2729df6d3413b784176492486cb9d`。

## 新增 Oracle 服务策略组与规则（2026-12-03）

用户授权新增 `Oracle服务` 选择组（位于 `DeepSeek` 之后，成员为 `DIRECT`、`🚀 默认代理`、全部自动策略与全部手动策略），新增 MetaCubeX `oracle_domain` MRS 规则提供者（`geosite/oracle.mrs`）及 `RULE-SET,oracle_domain,Oracle服务` 规则（位于 `microsoft_domain` 之后、`apple_cn_domain` 之前），并在 Quantumult X / Surge / Loon 格式转换器中补充 `oracle_domain → Oracle` 远程规则映射（现为 26 组、21 提供者、44 条规则）。独立推导先 37/37 复现上一版响应基线，再仅应用上述 Oracle 增量重新推导全部 37 组响应：24 组成功响应更新字节数与 SHA256，13 组（三个 sing-box minimal、五个 QX 纯节点/别名及五个错误响应）完全不变，全部 37 组状态码和响应头不变。当前源配置 SHA256 为 `5115ece782b5b706428836358a2880dd912bccb438feb4288f6414838f3f517d`，当前响应基线文件 SHA256 为 `debfacdfc7d4ed17693f5651d3c8e3c445043d5125a35fd75c8d0684084f5d76`。

[响应回归测试](<../config-baseline.spec.js>) 使用纯 Node.js 内存 KV 和 fetchMock（见 [测试辅助](<../helpers/node-test-env.js>)），禁用真实联网；[策略与转换测试](<../latest-config.spec.js>) 补充工厂深等、嵌套对象隔离、引用完整性及转换边界。

覆盖默认输出、Clash、Stash、Shadowrocket、sing-box 的普通/TUN/诊断配置、Quantumult X 节点/规则/别名、前缀关闭、缓存回退、空集合和不存在的集合。同时检查授权规则、DNS 地址和跨格式请求的对象隔离。

Clash/Mihomo 是源策略的主要保真目标。其它 target 保留既有转换和降级：Stash/Shadowrocket 省略不支持的字段，广告别名 `category-ads-all` 不等同于原 AWAvenue 规则；sing-box 重建 DNS/路由；QX 通过 `[filter_remote]` 映射公开 QX 规则列表并内联私网规则。没有验证真实客户端加载。

不要通过自动更新基线掩盖回归。未来主动改变行为时，必须先独立核对授权范围及预期差异。
