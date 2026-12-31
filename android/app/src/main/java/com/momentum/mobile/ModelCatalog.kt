package com.momentum.mobile

enum class Picker { Model, Thinking, Permission }

enum class Permission(val label: String, val detail: String, val wire: String) {
    ReadOnly("只读（旧配置）", "仅查看文件，不能修改文件或执行命令", "readonly"),
    Standard("标准", "在受限环境中修改项目，敏感操作需确认", "standard"),
    AutoReview("自动", "在电脑上直接运行，敏感操作经 AI 审查通过后执行", "auto-review"),
    Full("完全", "可访问工作区外的文件并执行命令，无需逐次确认", "full"),
    Unknown("权限待确认", "请在电脑端确认此会话的权限", "");

    companion object {
        val choices = listOf(Standard, AutoReview, Full)
        fun fromWire(raw: String?, fallback: Permission = if (raw == null) Standard else Unknown): Permission = when (raw) {
            null -> fallback
            "restricted", "sandbox" -> ReadOnly
            "auto_review" -> AutoReview
            "bypassPermissions" -> Full
            else -> entries.find { it.wire == raw } ?: fallback
        }
    }
}

data class ChatOptions(val model: String = "自动", val permission: Permission = Permission.Standard,
                       val thinkingLevel: String? = null, val providerId: String? = null)

data class PhoneModel(val id: String, val name: String, val thinkingLevels: List<String>?)
data class PhoneProvider(val id: String, val name: String, val currentModel: String?, val models: List<PhoneModel>)

// 默认供应商、当前会话绑定、菜单里正在浏览的供应商是三个独立状态。
data class PhoneModelCatalog(
    val providerId: String? = null,
    val providers: List<PhoneProvider> = emptyList(),
    val sessionProviders: Boolean = false,
    val autoReview: Boolean = false
) {
    fun provider(id: String?) = providers.find { it.id == (id ?: providerId) }
    fun model(choice: ChatOptions) = provider(choice.providerId)?.models?.find { it.id == choice.model }
    fun providerLabel(choice: ChatOptions) = provider(choice.providerId)?.name ?: choice.providerId ?: "电脑默认"
    fun label(choice: ChatOptions) = model(choice)?.name ?: choice.model
    fun pairLabel(choice: ChatOptions) = providerLabel(choice) + " · " + label(choice)
    fun isCurrent(choice: ChatOptions, provider: PhoneProvider, model: PhoneModel): Boolean =
        (choice.providerId ?: providerId) == provider.id && model.id == choice.model
    fun resolveDefaults(choice: ChatOptions): ChatOptions {
        val origin = provider(choice.providerId) ?: return choice
        return choice.copy(providerId = origin.id,
            model = if (choice.model == "默认模型") origin.currentModel ?: choice.model else choice.model)
    }
}

internal fun phoneCatalog(current: String?, providers: List<PhoneProvider>, configured: Boolean, autoReview: Boolean): PhoneModelCatalog {
    val visible = providers.filter { it.id.isNotBlank() && (configured || it.id == current) }
        .distinctBy { it.id }.mapNotNull { provider ->
            val items = provider.models.filter { it.id.isNotBlank() }.distinctBy { it.id }
            if (items.isEmpty()) return@mapNotNull null
            val repeated = items.groupingBy { it.name }.eachCount()
            provider.copy(
                name = provider.name.ifBlank { provider.id },
                currentModel = provider.currentModel?.takeIf { id -> items.any { it.id == id } },
                models = items.map {
                    if ((repeated[it.name] ?: 0) > 1 && it.name != it.id) it.copy(name = "${it.name} · ${it.id}") else it
                })
        }
    val names = visible.groupingBy { it.name }.eachCount()
    return PhoneModelCatalog(current, visible.map {
        if ((names[it.name] ?: 0) > 1 && it.name != it.id) it.copy(name = "${it.name} · ${it.id}") else it
    }, configured, autoReview)
}

internal data class SettingNotice(val text: String, val failed: Boolean = false)

internal fun acknowledgedModel(choice: ChatOptions, catalog: PhoneModelCatalog, accepted: Boolean,
                               model: String?, provider: String?): Boolean =
    accepted && if (catalog.sessionProviders || provider != null || model != null) {
        choice.providerId == provider && choice.model == model
    } else {
        // 旧版电脑只返回 ok，并且只支持当时的默认供应商。
        choice.providerId == catalog.providerId && catalog.model(choice) != null
    }
