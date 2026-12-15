# 分叉通过引用映射解析产物引用

一个 **Fork（分叉）** 读取它上方会话的回合，自己不保留回合行。建立 Fork 时，它用新的 id
复制分叉前的 **Artifact（产物）** 行，并零拷贝保留源字节。继承的回合仍然写着源 **Artifact**
的 id。没有映射时，读取继承回合的人会向 Fork 要一个它不持有的 **Artifact**，然后退回到另一个
**Artifact**。

Fork 为每个可继承的源 **Artifact** id 记录一条 **Fork Artifact Reference（分叉产物引用）**。
这一行把源 id 映射到 Fork 复制出的 **Artifact** id。Fork 的 Fork 也会复制来源会话的引用，
所以每个祖先 id 都能到达最新的副本。版本号不需要单独记录：`copyForFork` 保留它复制的
版本号。

每个回合和步骤读取器在返回 **Turn Summary（回合摘要）** 和已结算的 `tool-present-artifact`
输出之前，都通过这份映射解析其中的 **Artifact** id。原始 Session Event Log 不是回合读取器，
因此保持不变。源会话没有引用行，读到的仍是自己的 id。Fork 删除某个 **Artifact** 后，源 id
没有活着的目标，因此不再解析。

## 被否决的选项

- **改写源回合内容**：源记录不可变，复制全部回合也会改变 **Fork** 的含义。
- **按 `key` 和版本号查找目标**：删除过的 **Artifact** 可以让 `key` 被重新使用，查找可能指向
  错误的 **Artifact**；这不是 id 映射。
- **保留界面回退到最新 `Artifact`**：它会打开与卡片不同的交付物，并掩盖缺失的引用。
- **只在每个复制的 `Artifact` 行上存源 id**：**Turn Summary** 和步骤持有 id，不持有复制它的
  行；Fork 链也需要每个祖先 id。

## 结果

- 继承回合里的卡片打开 Fork 复制出的 **Artifact** 和准确版本。
- Fork 链把每个祖先的源 id 解析到自己的副本。
- 源会话、零拷贝字节和不可变版本保持原有行为。
- 被删除的复制 **Artifact** 或版本不再解析；**Artifacts View（产物视图）** 报告它不可用，
  而不是打开最新 **Artifact**。
