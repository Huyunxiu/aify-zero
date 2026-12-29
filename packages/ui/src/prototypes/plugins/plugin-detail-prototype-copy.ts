export type PluginDetailPrototypeCopy = {
  readonly activeVersion: string;
  readonly assignBotUpdated: string;
  readonly backToList: string;
  readonly botDescription: string;
  readonly botNameAify: string;
  readonly botNameReview: string;
  readonly canonicalId: string;
  readonly config: string;
  readonly configScopeHint: string;
  readonly dataDir: string;
  readonly dataDirValue: string;
  readonly descriptionParagraphOne: string;
  readonly descriptionParagraphTwo: string;
  readonly diagnostics: string;
  readonly diagnosticsHookAlert: string;
  readonly diagnosticsHookAlertDetail: string;
  readonly diagnosticsIntegrityOk: string;
  readonly diagnosticsIntegrityOkDetail: string;
  readonly diagnosticsRechecked: string;
  readonly diagnosticsUpdate: string;
  readonly diagnosticsUpdateDetail: string;
  readonly disabled: string;
  readonly docxDescription: string;
  readonly extensionsSection: string;
  readonly hookDescription: string;
  readonly hookRangeDescription: string;
  readonly hookRangeTitle: string;
  readonly hookReadBackDescription: string;
  readonly hookReadBackTitle: string;
  readonly hookTitle: string;
  readonly installMode: string;
  readonly installModeValue: string;
  readonly mcpDescription: string;
  readonly mcpExposure: string;
  readonly mcpMetadataDescription: string;
  readonly mcpStatus: string;
  readonly mcpTemplatesDescription: string;
  readonly metaTitle: string;
  readonly outputDirDescription: string;
  readonly outputDirTitle: string;
  readonly pluginName: string;
  readonly skillReviewDescription: string;
  readonly skillSection: string;
  readonly skillTableDescription: string;
  readonly mcpSection: string;
  readonly hookSection: string;
  readonly projectDescription: string;
  readonly projectName: string;
  readonly previousVersion: string;
  readonly recheck: string;
  readonly reloaded: string;
  readonly removedDescription: string;
  readonly removedTitle: string;
  readonly restore: string;
  readonly rollback: string;
  readonly saveHint: string;
  readonly saved: string;
  readonly source: string;
  readonly sourceValue: string;
  readonly unsaved: string;
  readonly update: string;
  readonly updated: string;
  readonly upToDate: string;
  readonly uninstallBody: string;
  readonly uninstallCancel: string;
  readonly uninstallConfirm: string;
  readonly uninstallTitle: string;
  readonly uninstalled: string;
  readonly version: string;
  readonly versionHistory: string;
  readonly keepRevisionsDescription: string;
  readonly keepRevisionsTitle: string;
  readonly save: string;
  readonly saveSuccess: string;
};

const ENGLISH: PluginDetailPrototypeCopy = {
  activeVersion: "Active",
  assignBotUpdated: "Bot assignment updated.",
  backToList: "This prototype does not change the page.",
  botDescription: "A ready Bot with the same local document tools.",
  botNameAify: "Aify",
  botNameReview: "Review Bot",
  canonicalId: "Canonical ID",
  config: "Configuration",
  configScopeHint: "A more specific scope overrides the value above it.",
  dataDir: "Data folder",
  dataDirValue: "~/.aify-zero/plugin-data/inst-word-01",
  descriptionParagraphOne:
    "Turns reports, plans, and work material into editable local DOCX files. It also adds paragraphs, compares changes, and adjusts tables in an existing document.",
  descriptionParagraphTwo:
    "The plugin reads the relevant body text and review marks before it edits. It checks the saved structure and reads the file again after a change. A conflict with an external editor keeps a draft and stops the overwrite.",
  diagnostics: "Diagnostics",
  diagnosticsHookAlert: "The guard hook can block a write",
  diagnosticsHookAlertDetail:
    "The hook uses onError: deny. A failed check stops the save.",
  diagnosticsIntegrityOk: "Package integrity",
  diagnosticsIntegrityOkDetail: "The current revision matches the saved pin.",
  diagnosticsRechecked: "Diagnostics checked again.",
  diagnosticsUpdate: "A new version is available",
  diagnosticsUpdateDetail: "v0.4.4 is ready to install.",
  disabled: "Disabled",
  docxDescription:
    "Reads the target paragraphs, tables, and review marks in a local DOCX file. Adds body text, rewrites the selected range, or changes the format.",
  extensionsSection: "Additional declarations",
  hookDescription:
    "Checks the table range and review state before a write to the document.",
  hookRangeDescription:
    "Checks the target range and the current selection before any paragraph changes.",
  hookRangeTitle: "Confirm the edit range",
  hookReadBackDescription:
    "Reads the saved file again and reports a structure mismatch.",
  hookReadBackTitle: "Read back after save",
  hookTitle: "Check before save",
  installMode: "Install mode",
  installModeValue: "Managed copy",
  mcpDescription:
    "Connects to the local Word document engine. Creates, reads, and edits DOCX files, then saves the result as a real file.",
  mcpExposure: "Mounted on demand",
  mcpMetadataDescription:
    "Reads and writes document properties such as title, author, and category.",
  mcpStatus: "Available",
  mcpTemplatesDescription:
    "Loads local templates and applies their styles, headers, and footers before a save.",
  metaTitle: "Details",
  outputDirDescription: "The folder that holds new DOCX files.",
  outputDirTitle: "Default output folder",
  pluginName: "Word",
  skillReviewDescription:
    "Reads comments and tracked changes, then lists the open review points without edits.",
  skillSection: "Skills",
  skillTableDescription:
    "Normalizes table headings and column widths, and confirms the selected range before it adds a row.",
  mcpSection: "MCP Servers",
  hookSection: "Plugin Hooks",
  projectDescription: "The current workspace for this prototype.",
  projectName: "Web app",
  previousVersion: "Rollback available",
  recheck: "Check again",
  reloaded: "Word reloaded.",
  removedDescription: "The prototype can restore the page for the next check.",
  removedTitle: "Word is uninstalled",
  restore: "Restore",
  rollback: "Roll back to v0.4.1",
  saveHint: "The more specific scope controls the active value.",
  saved: "Saved",
  source: "Source",
  sourceValue: "Registry",
  unsaved: "Unsaved changes",
  update: "Update",
  updated: "Word is now at v0.4.4.",
  upToDate: "Up to date",
  uninstallBody:
    "The Word plugin and its local data are removed. The prototype restores the page.",
  uninstallCancel: "Cancel",
  uninstallConfirm: "Uninstall",
  uninstallTitle: "Uninstall Word?",
  uninstalled: "Word is uninstalled.",
  version: "Version",
  versionHistory: "Version history",
  keepRevisionsDescription:
    "Keep comments and tracked changes when the plugin edits a file.",
  keepRevisionsTitle: "Keep review marks",
  save: "Save",
  saveSuccess: "Configuration saved.",
};

const CHINESE: PluginDetailPrototypeCopy = {
  activeVersion: "当前生效",
  assignBotUpdated: "已更新 Bot 分配。",
  backToList: "原型不改变页面。",
  botDescription: "一个已就绪的 Bot，可使用同一套本地文档工具。",
  botNameAify: "Aify",
  botNameReview: "Review Bot",
  canonicalId: "规范标识",
  config: "配置",
  configScopeHint: "更具体的范围会覆盖上层值。",
  dataDir: "数据目录",
  dataDirValue: "~/.aify-zero/plugin-data/inst-word-01",
  descriptionParagraphOne:
    "把报告、方案和工作资料整理为可继续编辑的本机 DOCX 文档，也适合在已有文件中补充段落、比较修订或调整表格。",
  descriptionParagraphTwo:
    "插件先读取相关正文与审阅信息再动手。修改后检查文档结构并回读内容，再保存并交付文件；遇到外部保存冲突会保留草稿并停止覆盖。",
  diagnostics: "诊断",
  diagnosticsHookAlert: "守卫钩子可以拦截写入",
  diagnosticsHookAlertDetail: "该钩子使用 onError: deny。检查失败时停止保存。",
  diagnosticsIntegrityOk: "包体完整性",
  diagnosticsIntegrityOkDetail: "当前修订与保存的 Pin 一致。",
  diagnosticsRechecked: "已重新检查诊断。",
  diagnosticsUpdate: "有新版本可用",
  diagnosticsUpdateDetail: "v0.4.4 已可安装。",
  disabled: "已停用",
  docxDescription:
    "对本机 DOCX 报告、方案和已有文档，先读取目标段落、表格及相关审阅信息，再插入正文、重写明确范围或调整格式。",
  extensionsSection: "扩展声明",
  hookDescription: "在写入文档前检查表格范围与审阅状态。",
  hookRangeDescription: "改写段落前检查目标范围与当前选区。",
  hookRangeTitle: "确认改写范围",
  hookReadBackDescription: "再次读取保存的文件，报告结构不一致。",
  hookReadBackTitle: "保存后回读",
  hookTitle: "保存前检查",
  installMode: "安装方式",
  installModeValue: "托管副本",
  mcpDescription:
    "连接包内本地 Word 文档引擎，创建、读取和编辑 DOCX，处理内容、排版、表格及批注修订，检查结构后保存为实际文件。",
  mcpExposure: "按需挂载",
  mcpMetadataDescription: "读取并写回文档属性，例如标题、作者和分类。",
  mcpStatus: "可用",
  mcpTemplatesDescription: "读取本地模板目录，在保存前套用样式、页眉和页脚。",
  metaTitle: "详情",
  outputDirDescription: "保存新 DOCX 文件的目录。",
  outputDirTitle: "默认保存目录",
  pluginName: "Word",
  skillReviewDescription: "读取批注与修订，汇总待处理问题，不改动正文。",
  skillSection: "技能",
  skillTableDescription: "整理表格表头与列宽，插入行前先确认选区。",
  mcpSection: "MCP 服务器",
  hookSection: "插件钩子",
  projectDescription: "当前原型使用的工作区。",
  projectName: "Web app",
  previousVersion: "可回滚",
  recheck: "重新检查",
  reloaded: "已重新加载 Word。",
  removedDescription: "原型可以恢复页面，方便继续检查。",
  removedTitle: "Word 已卸载",
  restore: "恢复",
  rollback: "回滚到 v0.4.1",
  saveHint: "更具体的范围控制当前生效值。",
  saved: "已保存",
  source: "来源",
  sourceValue: "注册源",
  unsaved: "有未保存的更改",
  update: "更新",
  updated: "Word 已更新到 v0.4.4。",
  upToDate: "已是最新",
  uninstallBody: "会移除 Word 插件及其本地数据。原型会恢复页面。",
  uninstallCancel: "取消",
  uninstallConfirm: "卸载",
  uninstallTitle: "卸载 Word？",
  uninstalled: "已卸载 Word。",
  version: "版本",
  versionHistory: "版本记录",
  keepRevisionsDescription: "插件编辑文件时保留批注和修订记录。",
  keepRevisionsTitle: "保留修订记录",
  save: "保存",
  saveSuccess: "配置已保存。",
};

export const pluginDetailPrototypeCopy = (
  language: string
): PluginDetailPrototypeCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
