# 行业专家术语表

V2.1 内置 121 个英中条目。词表由本项目整理，参考下列资料核对概念和译名，项目只收录短术语对应关系。不同机构及社区的译名可能有差异，常用译法可以在设置页覆盖。

| 专家 | 条目 | 参考来源 |
| --- | ---: | --- |
| 网络安全 | 41 | [NIST CSRC Glossary](https://csrc.nist.gov/glossary)、[微软零信任中文文档](https://learn.microsoft.com/zh-cn/security/zero-trust/zero-trust-overview) |
| 加密货币 | 41 | [以太坊文档和译文仓库](https://github.com/ethereum/ethereum-org-website)、[Pendle 官方术语表](https://docs.pendle.finance/pendle-v2/ProtocolMechanics/Glossary) |
| 航天科技 | 39 | [NASA SCaN Glossary](https://www.nasa.gov/reference/scan-glossary/)、[国家航天局交会对接报道](https://www.cnsa.gov.cn/n6758823/n6758838/c6771217/content.html)、[国家航天局停泊轨道科普](https://www.cnsa.gov.cn/n6758968/n6758973/c6811408/content.html) |

[浏览完整内置词表](../extension/expert-glossaries.js)

## 译法优先级

- 先在当前专家的词表中匹配完整术语，重叠时长词优先。例如 `Best Fixed APY` 匹配「最高固定年化收益率」。
- 自定义专家可以沿用内置词表。同一个英文术语以自定义译法为准。普通翻译继续由 DeepSeek 按语境处理。
- 词表随扩展安装。扩展在本地匹配当前批次，把命中的词和占位符随批次发给 DeepSeek，由模型安排句子语序。收到回复后，扩展校验占位符并填入指定译法。占位符缺失、重复或错位的段落保留原文，可重试。
- 匹配忽略英文大小写及词间空格、连字符的常见差异。未收录的词形和被网页标签拆成多个文本片段的术语可能由模型按语境翻译。

设置页的「自定义术语」每行填写一个 `英文 = 中文`。例如，选择网络安全词库作为基础，填入 `least privilege = 最小特权`，并点击「保存并使用专家」。回到页面重新点击「译」，可检查是否采用自定义译法。
