# Scholarly Provider

Scholarly 是内置数据源适配器（Provider），负责连接上游与规范内容契约。它把 Crossref、OpenAlex 和 Semantic Scholar 响应转换为[规范 Provider 契约](../index-provider-contract.md)，并可独立提供在线摘要页能力。

## 能力声明

| 注册                                  | 能力                       | 进程边界与不提供项            |
| ------------------------------------- | -------------------------- | ----------------------------- |
| `scholarly.NewIndexRegistration`      | `provider.IndexContent`    | `index` 进程；不提供在线动作  |
| `sources.ScholarlyAccessRegistration` | `provider.ArticleAbstract` | `serve` API；不提供索引或全文 |

索引进程和 API 进程分别构造所需注册，管理端按相同逻辑名称把两者聚合为 `index_content + article_abstract`。这就是“分进程注册”：同一二进制内的命令边界不同，不是两个常驻服务，也不是自动 fallback。索引能力不会让文章记录携带 `scholarly` provenance；在线能力也不要求文章曾由 Scholarly 索引。

## 托管代理归属

[运行配置](../configuration.md)中的 `scholarly` 代理开关只覆盖索引 adapter 发出的 Crossref、OpenAlex 和 Semantic Scholar HTTP，包括 source 查找、分页、DOI/batch 增强、重试和 Provider-local fallback。关闭时这些 client 明确忽略系统代理变量并受管直连；打开时只使用共用 `provider_proxy_url`，代理失败不会改成直连。

在线摘要 adapter 不发出 HTTP：它只根据已有 DOI 或 PMID 在本地生成受 host allowlist 约束的 HTTPS redirect，再由浏览器访问目的地。因此 `scholarly` 开关不代理该 redirect，也不影响 AI、通知/PushPlus 或其他非 Provider client。多进程索引中，Scholarly worker 从 stdin bootstrap 额外接收 OpenAlex/Semantic Scholar key pool、Crossref mailto pool 和 core 构造的工作集根路径；这些值不进入 request JSON、参数、环境、日志或格式化输出，通用边界见[索引与 Provider 契约](../index-provider-contract.md#provider-托管代理边界)。启动新 worker 前只会清理文件名与 JSON 元数据一致、早于索引 lease 且协议版本低于 8 的普通遗留 request 文件；新文件、无效文件和链接不会被删除。

## 索引上游职责

| 上游             | 请求时职责                                                       | 可进入规范内容的字段                                               |
| ---------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| Crossref         | 按 ISSN 获取主文章清单                                           | DOI、题名、作者、摘要、日期、卷期页码、撤稿关系                    |
| OpenAlex         | 按需补全 DOI 元数据；全部 Crossref ISSN 缺失或为空时提供来源清单 | DOI 增强提供标题、摘要和 OA；来源清单还提供自己的作者、日期和 PMID |
| Semantic Scholar | 按 DOI 批量增强                                                  | 题名、摘要、OA                                                     |

上游 URL、source ID、Crossref cursor、OpenAlex cursor 和 Semantic Scholar PDF/landing-page URL 不进入 `ArticleDraft` 或内容数据库。OpenAlex source ID 与 cursor 只存在于可丢弃 traversal checkpoint；Crossref cursor 可存在于 traversal 和私有工作集。成功 anchor 只使用规范书目信息和日期，不含 Provider/upstream ID 或 URL。

只要选中的目录被 `index_provider_routes` 路由到 `scholarly`，`openalex_api_key_pool`、`semantic_scholar_api_key_pool` 和 `crossref_mailto_pool` 都必须至少包含一个非空值。缺少任一类会在创建内容库、控制库或其他索引状态前失败。配置见[运行配置](../configuration.md)。

## 索引流程

对每个 `JournalCatalogEntry`：

1. 按维护的 `issn`、`eissn`、`all_issns` 构造去重候选。
2. 根据 `IndexFetchContext` 建立 Bootstrap、Incremental 或 FullRescan 窗口；Incremental 冻结 committed issue anchor 和日期下界，Crossref 另冻结本次遍历的 UTC 整秒上界 `T`。
3. 依次探测 Crossref `/journals/{issn}/works` 的完整创建日期范围；整刊 404 或为空时尝试下一个 ISSN。按下述 created 分片规则收集，单步最多消费一个响应，先返回不含文章的 Continue 供 core 确认进度。
4. 全部 ISSN 均无可用 Crossref 清单时，按 ISSN、再按维护标题/别名解析 OpenAlex source，并沿用其出版日期降序分页。
5. Crossref 的分片、父子总数和全局唯一数全部通过后，才按本地期次组排序，冻结 candidate 并选择完整的 candidate/base 窗口。
6. 只规范化当前选中输出页的 DOI，先按每批最多 500 个 ID 请求 Semantic Scholar，再为仍缺少字段的记录请求 OpenAlex。OpenAlex 每批最多 100 个 ID，URL 上限为 1,900 字节。完整结果映射为 `JournalDraft`、`IssueDraft` 和 `ArticleDraft`，不改变选中记录顺序。
7. 返回有界 `ProviderBatch`。Crossref Continue 保存收集状态或本地 keyset 位置；只有完整输出所选期次后才 Complete，由 core 在内容提交后保存成功 anchor。

空的创建日期子分片只表示该片完成，不能触发整刊 fallback 或推进 anchor。已有 anchor 的增量候选为空或找不到 base 时，仍保留同源无 update 过滤重放语义，避免把暂时没有更新误判为需要切换主清单。没有 DOI 的记录仍可在具备充分 bibliographic identity 时进入内容库，但不会进入 DOI 增强。

## 字段合并

| 规范字段                          | 顺序/规则                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `title`                           | Crossref，缺失或空白时按同一 DOI 使用 OpenAlex，再使用 Semantic Scholar                          |
| `authors`                         | Crossref 主清单中的有序作者显示名称                                                              |
| `abstract_text`                   | Crossref 去标记文本，缺失时 OpenAlex，再缺失时 Semantic Scholar                                  |
| `publication_year` / `date`       | Crossref 主清单的日期优先链                                                                      |
| `volume` / `issue_number` / pages | Crossref                                                                                         |
| `doi`                             | 规范化为小写标识符，不保存 DOI URL                                                               |
| `pmid`                            | Crossref 主清单中规范化后的 PMID                                                                 |
| `open_access`                     | 优先匹配的 Semantic Scholar 布尔值（包括 false）；否则判断 OpenAlex 的 best_oa_location 是否非空 |
| `retraction_dois`                 | Crossref `updated-by` 中 type 为 retraction 的全部规范 DOI，排序去重                             |

上表描述 Crossref 主清单的增强路径。独立的 OpenAlex 来源清单仍读取完整作品字段，包括 `authorships`、出版日期、`biblio`、`ids` 和 `open_access.is_oa`；两条路径的字段来源不能混用。

只有 Crossref 已有可用标题和去标记后非空摘要，且匹配的 Semantic Scholar 数据包含真实布尔 `isOpenAccess` 时，才跳过该 DOI 的 OpenAlex 请求。缺失或损坏的开放获取状态仍需要 OpenAlex；Crossref 缺文本时，Semantic Scholar 文本不能使优先级更高的 OpenAlex 文本被跳过。重复 DOI 的需求合并，但不改变输出顺序或数量。必需来源失败会使整页失败，未使用的 OpenAlex 服务则不会影响字段已完整的页面。这是每页依赖选择，不是跨更新缓存。

OpenAlex DOI 请求只选择 `doi,display_name,title,abstract_inverted_index,best_oa_location`，规划器和发送器使用同一字段集；完整来源清单投影不变。Semantic Scholar 选择 `externalIds,title,isOpenAccess,abstract`。较窄字段可减少响应字节，并可能在同一 URL 内容纳更多 DOI。在使用 32 字符密钥的既有测试场景中，225 个 DOI 仍需 5 次请求，其前 200 个从 5 次降为 4 次；这是特定场景的计数，不是普遍节省比例。

Provider 不返回 PDF URL、landing page、permalink 或 content location。在线全文不是 Scholarly 当前声明的能力。

标题增强只接受规范 DOI 与 Crossref 记录匹配的响应，优先级为 Crossref、OpenAlex、Semantic Scholar，不改变原 DOI、日期或期次。现有 Semantic Scholar 批量请求已包含 `title`，无需额外标题请求。所有来源都没有可用标题时，有有效规范 DOI 的记录以空标题保留身份、页位置和元数据，不存占位文本，仍校验选中记录数量；无规范 DOI 的无标题记录不能推进检查点。错配响应不能提供标题，界面缺标题提示也不能替代导出中的真实空标题和 DOI。

通用 Crossref `relation` 不表示撤稿，不能填充 `retraction_dois`。`updated-by` 中 correction 等其他 update type、格式不合法的 DOI、source 标签、更新时间和原始 update payload 都会被忽略；多个来源重复报告同一撤稿 DOI 时只保留一条。

## Crossref 分页

[2026-08 官方公告](https://community.crossref.org/t/changes-to-cursors-filtering-and-sorting-in-the-rest-api/16246)及其 [8 月 24 日上线确认](https://community.crossref.org/t/changes-to-cursors-filtering-and-sorting-in-the-rest-api/16246/4)说明：cursor 不会过期，也不固定结果集；`cursor` 与 `published` 等出版日期排序组合会被拒绝，每次续页必须重复相同查询参数。

LitRadar 采用官方建议的“小窗口、created 条件、小结果单响应、核对首响应总数、大结果无排序后本地整理”。保留 update 条件并遍历完整 created 历史，符合[官方技术团队的组合过滤建议](https://community.crossref.org/t/date-range-search-of-index-changes-seems-to-retrieve-too-many-records/1468/8)；自动二分、去重和分片树守卫是本项目的实现方式。

所有请求使用 `https://api.crossref.org/v1/journals/{issn}/works` 和 `type:journal-article`：

| 步骤            | 查询与完成条件                                                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 根分片          | 直接查询 `[C,T]`，`C` 固定为 UTC `1970-01-01T00:00:00`，不再单独请求最早记录；根探测 HTTP 404 与原发现请求一样尝试下一个 ISSN。                                            |
| 普通分片        | 查询 `[C,T]` 或其子区间，无 cursor、无 sort/order、`rows=1000`。响应条数必须等于 `min(message.total-results,1000)`；总数不超过 1000 时，实际条数和唯一数必须都与总数相等。 |
| 1001–5000 条    | 丢弃探测响应的文章前缀，该片从 `cursor=*&rows=1000` 完整重取，无 sort/order；后续只改变 cursor，其他参数固定，不使用 offset。                                             |
| 大于 5000 条    | 丢弃探测响应的文章前缀，将 UTC 整秒闭区间 `[a,b]` 二分为 `[a,m]`、`[m+1,b]`；继续单响应探测，最大深度 64。单秒仍大于 1000 条时按上一行用 cursor 完整重取。               |
| 完整性校验      | 每片累计条数、唯一数和首响应总数一致；每页总数不得漂移，父片等于子片之和，根总数等于全局唯一数。游标最后一页恰好满 1000 条时继续确认终止响应，不能仅凭已达到总数提前完成。 |

单次请求固定为 [官方允许的最大值 1000 条](https://github.com/CrossRef/rest-api-doc#rows)，并用 `select` 只取工作集消费的字段（DOI、题名、卷期页码、摘要、四种出版日期、`created`、作者和 `updated-by`；Crossref 不提供可选择的 PMID）。实测 1000 条约 1–5 MiB，单次耗时与 225 条全字段相当。不使用 `rows=0` 探测或超限回退。

带更新过滤的根总数为 0 时不视为空刊，仍按 anchor 规则无过滤重放；只有无更新过滤的根总数为 0 才尝试下一个 ISSN 或 OpenAlex。多秒游标分片重试一次后仍漂移时，丢弃该片记录并按创建时间二分，不再整刊失败。

日期边界采用官方支持的[包含式 UTC 秒精度](https://community.crossref.org/t/query-the-rest-api-with-hour-minute-second-resolution/13821)。有界 Incremental 在每个分片附加相同的 `from-update-date:<anchor 的 from_sync_date>` 和 `until-update-date:T`，创建日期则始终覆盖整刊历史。下界按下文 anchor 规则取上一期和前一期的最早 Crossref 创建日期；旧 anchor 保存的日期晚于 `T` 的日期时（例如提前出版的下一年卷），改用 `T` 的日期往前一年，不再去掉 update 条件扫描整刊历史。因此早年创建、最近修改的 DOI 不会因创建年份早于更新下界而被排除。无 anchor、FullRescan 或同源无界重放去掉全部 update 条件，只保留完整 created 范围和同一 `T`；无界重放还保留已经冻结的 candidate。

重复、短页与计数矛盾或记录越界时，未发布的叶片最多重取一次，保留其他已验证片；父子/全局计数漂移最多重建一代。预算持久化，重试不改变 `C/T`，持续异常明确失败，不推进成功 anchor。普通 HTTP/transport 重试按后文的有限预算处理，HTTP 500 不会触发更换 cursor 或整片重扫。

created 不变只能稳定分片归属，不能冻结文章字段或 update 条件的成员资格。跨出固定 update 上限、等量替换、journal/type 变更和延迟入索引仍可能影响结果，部分情况无法由计数发现。固定 cursor、`T`、本地缓存和计数相等都不是远端快照保证；本流程也不会因为远端本次未返回某篇文章而删除已有内容。

### 本地工作集与排序

工作集位于 core 提供的 `data/index-work/scholarly/`，与内容库、控制库、Git、内容发现和备份分离。随机 token 只定位当前 catalog 和冻结 context 的普通文件；打开和清理前校验归属、路径、symlink/reparse point，不自动删除未知或其他期刊的文件。工作集仅保存消费所需的书目字段、created 时间及进度，不保存凭据、mailto、代理、references 或上游资源 URL。

收集页和分片状态在同一 SQLite 事务内保存，验证完成后结果固定。相同期次先聚合为连续组：按组内最大出版日期降序，再按可用年份、数值卷期降序和 fingerprint 字节序排序；组内按日期降序、记录 key 升序。缺失月/日只在排序键中补 01，不改变内容日期精度，无日期记录排后。这个顺序由本地规则确定，不声称复刻上游旧排序的隐含平局规则。

查询通过持续维护的索引和 keyset 分页，每个输出页最多 225 条、16 MiB payload，不在内存中构造整刊切片，也不依赖 `/tmp` 大排序文件。工作集使用 4 MiB SQLite page cache、关闭 mmap，主文件上限 4 GiB；page cache 不是进程 RSS 上限，事务日志还需要额外磁盘空间。HTTP 响应仍限 16 MiB，225 条探测也受此限制；单条元数据大小不固定，较少条数不保证永不超限。磁盘满、容量或响应超限都会失败并保留正式内容和旧成功 anchor，不截断结果凑数。

core checkpoint 是确认进度的权威。缓存超前一页时先重放该已暂存步骤；内容已提交而控制事务失败时依靠既有 identity/upsert 重放。工作集缺失或可识别的自有文件损坏时，从同一 `C/T`、update 条件和 candidate 重建，不继续缺少前缀的旧 cursor。Provider 准备返回 Complete 时可清理缓存；若随后 core 提交失败，恢复仍按缺失缓存规则重取。路径或身份不匹配直接失败。

完整 Ready 工作集已无更新过滤时，若无法安全确定边界，就在同一自有工作集中把选择改为 Unbounded，不重复下载相同范围；冻结候选缺失仍会失败。真正经过过滤的结果继续保守地无过滤重取。选择 ACK 丢失时，从持久化的 Emit 选择恢复窗口阶段；仅看到无过滤 Collect 检查点不触发复用。结构、归属校验和工作集缺失或损坏时的恢复规则保持不变。

### 请求预算

当前 [Crossref REST API 访问合同](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/) 的 polite pool 为 `10 req/s`、并发 `3`。Scholarly 对整个父进程树使用一个公共 epoch，每 110 ms 允许一个请求尝试，约为 `9.09 req/s`；最多三个期刊子进程各有一个请求在途。每次重试也必须取得下一个未来相位，错过的相位不会补发成突发流量。

mailto 是 Crossref 的联系身份，不是独立配额凭据。客户端稳定使用池中的第一个 mailto；一个和三个 mailto 得到完全相同的速率/并发预算，不轮转身份来放大容量。

## OpenAlex fallback 与已知限制

OpenAlex `/sources` 以 ISSN 精确查询优先，题名 search 只作为 fallback。source works 使用 `primary_location.source.id`、`type:article|book-chapter`、cursor 和 `publication_date:desc`；`book-chapter` 覆盖以 ISSN 编目的连续出版物，`book`、`paratext`、`other` 和 `editorial` 仍被排除。Incremental 每页固定携带 anchor 的 `from_created_date` 下界。

某些 OpenAlex 套餐拒绝 `from_created_date`。客户端只对明确的 plan-restriction 错误启用一次 Provider-local fallback：清除日期 filter 和旧 query cursor，从 source 头部重放；核心模式和控制协议不变化。普通 429 仍然失败，不会被误判为套餐 fallback。

2026 年 9 月 16 日的在线检查中，所配置免费 OpenAlex 密钥返回每密钥 `30 req/s` 的限制。LitRadar 使用跨进程 40 ms 槽位（每密钥每秒启动 25 次）：进程 `p` 拥有 `epoch + p * 40 ms + n * actual_process_count * 40 ms`。执行器数量只重新分配槽位，不放大密钥预算；账号实际响应优先于通用文档，本配置不假定拥有 100 RPS 权限。

所有健康 OpenAlex 密钥参与调度，只有成功响应和明确的每日额度响应更新额度估计；每秒速率 429 的头字段不能把密钥错误地耗尽到午夜。额度未知时，每个密钥、每个进程允许一次探测。默认每个执行器 6 个工作线程、3 个期刊执行器，共 18 个 DOI 任务；显式上限分别为 32、3，聚合容量 96。每日预留公式为 `max(total_inflight_capacity * list_cost, actual_process_count * search_cost)`，初始 `list_cost=1`、`search_cost=10`，因此 `6 × 1`、`6 × 3`、`32 × 3` 分别预留 10、30、96 个积分。可信的更高成本只上调对应估计；内部 `source_search` 使用搜索类别，DOI、来源 ISSN 和来源作品使用列表类别。

[OpenAlex deprecation 说明](https://help.openalex.org/guides/deprecations)记录其自 2026 年 2 月起忽略 mailto。LitRadar 的 source、source search、source works 和 DOI 请求均不发送 Crossref mailto，URL 长度预算也只计入 OpenAlex key。

已知限制：source-works fallback 请求 `per-page=200`，超过 [OpenAlex 分页说明](https://help.openalex.org/guides/page-through-results)支持的上限 100；上游目前仅把 200 作为已弃用的 legacy 行为接受，不保证继续可用。该限制只影响全部 ISSN 都没有可用 Crossref 清单时的 OpenAlex source 清单路径；改为 100 时需要同步调整分页终止条件和 fixtures。

## Issue anchor、fallback 与能力边界

Scholarly anchor v1 使用 Provider 私有 JSON，保存规范 issue fingerprint 和可用的 `from_sync_date`。Crossref 成功完成时，`from_sync_date` 取新 anchor 所在期次及其前一期全部记录中最早的 Crossref `created` UTC 日期：这两期记录之后的任何更新都不早于创建时间，下一次增量因此能看到完整的边界期次和上一期，又不必重扫整年的更新。OpenAlex 路径的 anchor 仍取出版年份的 1 月 1 日。Crossref anchor 还可选保存该期次按记录 key 排序的前 3 个规范 DOI（`dois`）：下次按 fingerprint 找不到边界期次时（典型情况是只有在线日期的边界文章后来分入正式卷期），在工作集中按这些 DOI 找到它们现在所在的期次，以该期次与原日期边界中较早的日期作为输出下界，不再无过滤重放整刊历史；DOI 也找不到时仍按原规则重放。0.6.3 及更早版本不能解析带 `dois` 的 anchor；回退到这些版本时，需要同时恢复首次用新版本运行前备份的 `data/index-control/<catalog>.sqlite`。fingerprint 与内容 issue identity 的优先级一致：

1. publication year + 规范化 volume/issue（至少一个存在）；
2. 规范日期；
3. 规范化 issue title，可带 publication year。

Crossref Incremental 在整个工作集验证后，才从本地首个有效期次组冻结 candidate head。输出范围包含 candidate 与 base 的组内最大日期之间的全部期次组，也完整包含两端同日平局的其他组；只有最后一个选中组全部输出才 Complete。按组内最大日期严格晚于冻结 candidate 的新组不参与本次输出。base 缺失、candidate 可证明旧于 base、日期区间倒置或 fingerprint 不足以确定边界时，切换同源无 update 条件的完整收集。无界模式保留冻结 candidate，重取后 candidate 消失则失败。

OpenAlex 使用有序分页与整期边界停止规则；套餐拒绝日期 filter 时改为无过滤重放。两条路径的 next anchor 都取冻结 candidate，不因恢复时出现新 head 而重新计算。日期 filter 不能替代期次边界校验。

traversal checkpoint 为 v3，保存冻结窗口、Crossref token/收集阶段/计数或本地输出位置，受 65,536 字节上限约束。v3 改为 1000 条分页、选择字段和无发现请求，旧 cursor 的查询参数不再相同，因此恢复时只接受 v3；其他版本、无版本或损坏状态会报 `scholarly checkpoint is invalid or obsolete; restart the indexing run`，处理见 [CLI 参考](../cli.md#无效的-traversal-checkpoint)。成功 anchor 为 v1；遍历格式独立于内容库、控制库和批次账本版本，存储版本见[数据库参考](../database.md#连接和版本)。

同次中断恢复可复用已验证片和当前有效 cursor。下一次独立 `--update` 必须新建查询和 `T`，保留成功边界整期补查，才能收录上次期次后来追加的文章；终点 cursor 不是永久变更水位。增量窗口按已保存的上一期和前一期确定，没有固定回看 7 天或 30 天的窗口。

这条边界增量能发现新期次和成功边界期次后续追加的文章，但不保证发现更早历史期次的补录，也不保证刷新边界以前文章的摘要、OA、作者或撤稿关系。需要核对历史回填和旧元数据时运行 `--full-rescan`；该模式扫描完整 source 历史且不生成 changes JSON。

## Semantic Scholar 节流

请求为 `POST /graph/v1/paper/batch`，最多 500 个规范 DOI ID。当前 [Semantic Scholar API 合同](https://www.semanticscholar.org/product/api) 的入门配额为每 API key `1 req/s`。Scholarly 对每个合法 key 使用 1,100-ms 跨进程相位，约为 `0.909 req/s/key`；实际请求路径会把更小的内部间隔钳制到 1,100 ms。

key `k`、进程 `p` 的相位为 `epoch + p × 1,100 ms + k × 1,100 ms / key_count + n × process_count × 1,100 ms`。key 间在一个周期内均匀错开，使串行 batch 调用也能使用两个或三个独立 key 的容量；对任一 key，全部进程合并后仍至少间隔 1,100 ms。401/403 只禁用被选 key，429 使用 Retry-After 与退避的较大值冷却被选 key，5xx/传输失败可切换到其他健康 key，但每次尝试仍需自己的未来相位。

这些相位只协调同一条 `litradar index` 命令创建的进程树，不是跨命令、跨主机或跨应用的分布式限流器。key 的认证/冷却观测保守地保存在各子进程中，因此另一个子进程可能需要独立观察同一失效响应；公共相位仍保证它们不会叠加超过每 key 的本地计划速率。其他客户端共享同一 key 或上游临时降额时仍可能产生 429；调用方应把它视为外部协调信号，而不是通过更激进重试绕过。

“No valid paper ids given” 按空增强处理；其他不接受的 4xx 明确失败。

## 在线摘要页

Scholarly 在线 adapter 不请求或读取索引时保存的 URL：

1. `ArticleLocator` 有 DOI 时，生成当前请求的 `https://doi.org/{doi}`；
2. 否则有 PMID 时，生成 `https://pubmed.ncbi.nlm.nih.gov/{pmid}/`；
3. 两者都没有时返回 `NotFound`。

该摘要能力使用上述规范目的地。注册的精确 allowlist 只有 `doi.org` 和 `pubmed.ncbi.nlm.nih.gov`；API 再执行统一 HTTPS/host 校验并返回 no-store 307。生成 URL 不写回数据库。前端文章详情弹窗展示本地已存元数据，不调用该 adapter。

在默认摘要顺序中，scholarly 在有 DOI/PMID 时通常先返回，否则或解析失败时由后续 Provider 继续处理；顺序配置与 `index_provider_routes` 相互独立，见[运行配置](../configuration.md#provider-路由语法)。

## 重试、日志与秘密

Crossref 单次尝试的超时取 `--timeout` 与 60 秒的较大值：Crossref 列表查询常有 20–30 秒的长尾，客户端提前放弃的请求仍在服务端占用并发名额，会让随后的请求直接收到 429。429 和 5xx 最多尝试 6 次，本地退避为带抖动的指数退避（第 n 次失败后等待 2ⁿ 秒的一半到全额，上限 32 秒）；适用的无响应传输失败最多尝试 3–6 次：按生效超时选择总包络不超过 180 秒的最大次数，60 秒时为 3 次。可重试状态采用 `Retry-After`（整数秒或 HTTP 日期）与本地退避的较大值。每个逻辑 Crossref、OpenAlex 或 Semantic Scholar 请求都有 180 秒单调时钟上限，覆盖接纳、相位或冷却等待、HTTP 尝试和退避；调用方更早的截止时间优先。无法容纳服务端等待时间时立即返回可恢复失败，不提前重试。OpenAlex 和 Semantic Scholar 最多尝试 `key_count + 2` 次，每次重试或故障切换都必须取得新的未来相位；认证失败只禁用所选密钥。

Crossref 在逻辑请求之间保留已观察到的服务端冷却，即使本次重试被截止时间拒绝也不丢失。HTTP 日期接受首选 IMF 格式及 [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-date-time-formats) 要求的两种旧格式。

OpenAlex 区分明确的每日额度耗尽与每秒或未知原因的 429。只有成功或明确额度不足响应更新每日余额；临时 429 中的 `remaining=0` 与午夜重置不能污染可信余额。同周期成功响应保留较小余额，冷却时间单调推进，迟到的较短响应不能缩短它。收到 429 响应头立即发布冷却，读取正文期间不释放在途预留。损坏或截断正文仍保留状态和 `Retry-After`；超大响应会结束本次逻辑请求，同时保留对其他请求的节流。

请求调度等待遵守同一截止时间，并考虑最早恢复的密钥，即使通常优先选择另一密钥。取消 OpenAlex 预留时只释放自身在途占用。DOI 批次终态失败会停止接纳后续批次，并等待已接纳工作结束。进程组相位从初始 UTC 时刻出发，随后按单调经过时间推进，因此本地系统时钟调整不会缩短冷却。

Crossref、OpenAlex 和 Semantic Scholar 共用的 HTTP client 禁止自动重定向。任何 3xx 都在原始上游响应处失败，不会访问 `Location`，也不会把 Semantic Scholar `x-api-key`、DOI batch body 或查询参数转发到其他 origin/协议。

所有 Scholarly JSON 响应的解压后上限为 16 MiB。读取先检查可用的 Content-Length，再对透明解压后流最多保留 `limit + 1` 字节，所以 chunked 响应或小 gzip/大解压正文也会明确失败。超限不参与 transport retry 或 key failover，也不保留响应正文。

每次逻辑请求的成功、失败和 retry 会汇总到 `index.provider.attempts` 结构化终态事件。OpenAlex/Semantic Scholar 尝试事件只增加安全的 key-slot 编号、状态分类、retry 标志和耗时，不记录 key 值或请求体。内容库没有 API call/statistics 表。Crossref 无响应传输失败在尝试记录和返回错误中都固定为 `transport failure`，不保留可能携带 URL 或查询参数的 Go `net/http` 原始错误。API key、完整查询秘密、DOI 请求体、响应正文和上游 URL 不进入安全错误或持久状态；Semantic Scholar 非白名单错误正文会折叠为固定消息。

调度器暴露的是有安全余量的可用容量，不是吞吐保证。实际吞吐近似受 `min(Provider 预算, 在途容量 / 响应延迟, 产生工作速率)` 限制；低 worker、慢响应或工作不足不能被标记为限流器利用率不足，也不承诺精确 100% 使用或任何外部状态下都零 429。

## 维护测试

修改 adapter 时至少覆盖：

- Crossref created/update 组合、UTC 包含式秒分界、0/1000/1001/5000/5001 条与空子片、多秒游标漂移后二分、单次响应大小保护、根探测 404 的多 ISSN 和 OpenAlex fallback；
- 10,001/100,001 条分散创建日期或集中单秒的完整收集，去重、父子/根计数和持久重试预算；
- 本地乱序期次归并、同日平局、整期 base 补查，以及下一次 update 新增的边界文章；
- Crossref/OpenAlex 规范字段产生相同 issue fingerprint，anchor 不含上游 ID；
- missing-base 无过滤重放和 OpenAlex 后续页套餐 fallback 保持冻结 candidate；
- OpenAlex DOI 批量去重、source 匹配和 undated 请求；
- Semantic Scholar 500 ID 分批、节流和错误分类；
- 不同上游 payload 产生相同规范文章；
- 规范 batch 中没有 Provider/source/URL 字段；
- DOI/PMID 在线动作、缺失标识和 host allowlist；
- v2 traversal 与旧版本拒绝、缓存超前、缓存丢失/损坏、内容提交后控制失败、路径拒绝和磁盘容量错误；
- traversal checkpoint 重放不复制内容、重复生成相同变更事件或改变 ID；
- 受管直连、显式代理无直连 fallback，以及多进程代理秘密边界。
