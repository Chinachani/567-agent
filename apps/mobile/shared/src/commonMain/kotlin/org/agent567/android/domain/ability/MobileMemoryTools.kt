package org.agent567.android.domain.ability

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*
import org.agent567.android.core.auth.SecretStore

internal object MobileMemoryTools {
    private const val MAX_ARGUMENTS = 8_000
    private const val MAX_GRAPH = 16_000
    private const val MAX_ENTITIES = 64
    private const val MAX_RELATIONS = 128
    private const val MAX_OBSERVATIONS = 32

    private fun text(limit: Int) = buildJsonObject {
        put("type", "string")
        put("minLength", 1)
        put("maxLength", limit)
    }

    private fun array(item: JsonObject, max: Int = 16, min: Int = 1) = buildJsonObject {
        put("type", "array")
        put("items", item)
        put("minItems", min)
        put("maxItems", max)
    }

    private fun fields(vararg properties: Pair<String, JsonObject>) = buildJsonObject {
        put("type", "object")
        put("properties", JsonObject(properties.toMap()))
        put("required", JsonArray(properties.map { JsonPrimitive(it.first) }))
        put("additionalProperties", false)
    }

    private val label = text(128)
    private val observations = array(text(1024), MAX_OBSERVATIONS)
    private val entity = fields("name" to label, "entityType" to label, "observations" to array(text(1024), MAX_OBSERVATIONS, 0))
    private val relation = fields("from" to label, "to" to label, "relationType" to label)
    private val graph = fields("entities" to array(entity, MAX_ENTITIES, 0), "relations" to array(relation, MAX_RELATIONS, 0))

    private fun tool(name: String, description: String, vararg parameters: Pair<String, JsonObject>) = buildJsonObject {
        put("name", name)
        put("description", description)
        put("inputSchema", fields(*parameters))
    }

    val tools: List<JsonObject> = listOf(
        tool("create_entities", "在手机本地创建实体，名称唯一。没有观察记录时传空数组。", "entities" to array(entity)),
        tool("create_relations", "在已有实体间创建有向关系。", "relations" to array(relation)),
        tool("add_observations", "向已有实体追加观察记录，自动去重。",
            "observations" to array(fields("entityName" to label, "contents" to observations))),
        tool("delete_entities", "按名称删除实体和关联的所有关系。", "entityNames" to array(label)),
        tool("delete_observations", "从指定实体中删除完全匹配的观察记录。",
            "deletions" to array(fields("entityName" to label, "observations" to observations))),
        tool("delete_relations", "按起点、终点和类型删除指定关系。", "relations" to array(relation)),
        tool("read_graph", "读取手机本地的完整记忆图。"),
        tool("search_nodes", "按名称、类型或观察记录搜索实体，忽略大小写，并返回命中实体间的关系。", "query" to text(256)),
        tool("open_nodes", "按准确名称读取实体及所选实体间的关系。", "names" to array(label)),
    )

    private fun JsonObject.string(field: String) = getValue(field).jsonPrimitive.content

    private fun validate(value: JsonElement, schema: JsonObject) {
        when (schema.string("type")) {
            "object" -> {
                val properties = schema.getValue("properties").jsonObject
                require(value is JsonObject && value.keys == properties.keys) { "参数缺失或包含不支持的字段。" }
                for ((key, child) in properties) validate(value.getValue(key), child.jsonObject)
            }
            "array" -> {
                val min = schema.getValue("minItems").jsonPrimitive.int
                val max = schema.getValue("maxItems").jsonPrimitive.int
                require(value is JsonArray && value.size in min..max) { "数组需包含 $min 到 $max 项。" }
                for (item in value) validate(item, schema.getValue("items").jsonObject)
            }
            "string" -> {
                val limit = schema.getValue("maxLength").jsonPrimitive.int
                require(value is JsonPrimitive && value.isString && value.content.length <= limit && value.content.isNotBlank()) {
                    "需要非空字符串，长度上限为 $limit。"
                }
                require(value.content.encodeToByteArray().decodeToString() == value.content) { "字符串包含无效字符。" }
            }
        }
    }

    fun call(name: String, arguments: JsonObject, secrets: SecretStore, key: String): String {
        val tool = tools.find { it.string("name") == name } ?: return failure("未知的本地记忆工具。")
        if (key.isBlank()) return failure("缺少本地记忆存储标识。")
        try {
            validate(arguments, tool.getValue("inputSchema").jsonObject)
            require(arguments.toString().length <= MAX_ARGUMENTS) { "本次参数过长，请分批操作。" }
        } catch (error: IllegalArgumentException) {
            return failure(error.message ?: "记忆参数无效。")
        }
        return try {
            synchronized(secrets) {
                val stored = secrets.get(key)
                val result: String
                val updated: String?
                try {
                    val memory = if (stored == null) Memory() else load(stored)
                    result = memory.execute(name, arguments).toString()
                    require(result.length <= MAX_GRAPH) { "结果过长，请缩小范围。" }
                    updated = if (memory.changed) memory.snapshot().toString() else null
                    require(updated == null || updated.length <= MAX_GRAPH) { "手机记忆已满，请先删除不需要的记录。" }
                } catch (error: IllegalArgumentException) {
                    return failure(error.message ?: "记忆操作失败。")
                }
                if (updated != null) secrets.put(key, updated)
                result
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failure("无法读写手机本地记忆，请检查存储后重试。")
        }
    }

    private fun failure(message: String) = buildJsonObject { put("error", message) }.toString()

    private fun compactGraph(raw: String): String {
        require(raw.length <= MAX_GRAPH)
        var depth = 0
        var quoted = false
        var escaped = false
        return buildString(raw.length) {
            for (char in raw) {
                if (quoted) {
                    if (!escaped && char == '"') quoted = false
                    escaped = !escaped && char == '\\'
                } else when (char) {
                    '"' -> quoted = true
                    '[', '{' -> require(++depth <= 4)
                    ']', '}' -> require(--depth >= 0)
                    ' ', '\r', '\n', '\t' -> continue
                }
                append(char)
            }
        }
    }

    private fun load(raw: String): Memory {
        try {
            val compact = compactGraph(raw)
            val data = Json.parseToJsonElement(raw).jsonObject
            validate(data, graph)
            require(data.toString() == compact)
            val memory = Memory()
            val entities = data.getValue("entities").jsonArray
            val relations = data.getValue("relations").jsonArray
            require(memory.createEntities(entities).size == entities.size)
            require(memory.createRelations(relations).size == relations.size)
            memory.changed = false
            return memory
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException("本地记忆数据损坏或超限，已停止操作并保留原数据。")
        }
    }

    private class Memory {
        private val entities = linkedMapOf<String, JsonObject>()
        private val relations = linkedSetOf<JsonObject>()
        var changed = false

        fun snapshot(selected: Collection<JsonObject> = entities.values): JsonObject {
            val names = selected.mapTo(mutableSetOf()) { it.string("name") }
            return buildJsonObject {
                put("entities", JsonArray(selected.toList()))
                put("relations", JsonArray(relations.filter { it.string("from") in names && it.string("to") in names }))
            }
        }

        fun createEntities(items: JsonArray) = JsonArray(items.filter { item ->
            val record = item.jsonObject
            val name = record.string("name")
            val notes = record.getValue("observations").jsonArray
            require(notes.distinct().size == notes.size) { "同一实体中的观察记录不能重复。" }
            val existing = entities[name]
            require(existing == null || existing == record) { "存在同名实体，请使用 add_observations 追加记录。" }
            if (existing == null) {
                require(entities.size < MAX_ENTITIES) { "实体数量已达上限。" }
                entities[name] = record
                changed = true
            }
            existing == null
        })

        fun createRelations(items: JsonArray) = JsonArray(items.filter { item ->
            val edge = item.jsonObject
            require(edge.string("from") in entities && edge.string("to") in entities) { "请先创建关系两端的实体。" }
            val added = relations.add(edge)
            require(relations.size <= MAX_RELATIONS) { "关系数量已达上限。" }
            if (added) changed = true
            added
        })

        private fun updateNotes(item: JsonObject, add: Boolean): JsonObject {
            val name = item.string("entityName")
            val record = requireNotNull(entities[name]) { "找不到要修改的实体。" }
            val notes = record.getValue("observations").jsonArray.toMutableSet()
            val values = item.getValue(if (add) "contents" else "observations").jsonArray
            val affected = if (add) values.filter { notes.add(it) } else values.filter { notes.remove(it) }
            require(notes.size <= MAX_OBSERVATIONS) { "单个实体最多保存 $MAX_OBSERVATIONS 条观察记录。" }
            if (affected.isNotEmpty()) {
                entities[name] = JsonObject(record + ("observations" to JsonArray(notes.toList())))
                changed = true
            }
            return buildJsonObject {
                put("entityName", name)
                put(if (add) "addedObservations" else "deletedObservations", JsonArray(affected))
            }
        }

        fun execute(name: String, args: JsonObject): JsonElement {
            fun items(field: String) = args.getValue(field).jsonArray
            return when (name) {
                "create_entities" -> createEntities(items("entities"))
                "create_relations" -> createRelations(items("relations"))
                "add_observations" -> JsonArray(items("observations").map { updateNotes(it.jsonObject, add = true) })
                "delete_observations" -> JsonArray(items("deletions").map { updateNotes(it.jsonObject, add = false) })
                "delete_entities" -> {
                    val names = items("entityNames").map { it.jsonPrimitive.content }.toSet()
                    val removed = names.count { entities.remove(it) != null }
                    relations.removeAll { it.string("from") in names || it.string("to") in names }
                    changed = removed > 0
                    buildJsonObject { put("deletedEntities", removed) }
                }
                "delete_relations" -> {
                    val removed = items("relations").count { relations.remove(it.jsonObject) }
                    changed = removed > 0
                    buildJsonObject { put("deletedRelations", removed) }
                }
                "read_graph" -> snapshot()
                "open_nodes" -> snapshot(entities.values.filter { it.getValue("name") in items("names") })
                "search_nodes" -> {
                    val query = args.string("query")
                    snapshot(entities.values.filter { record ->
                        record.string("name").contains(query, ignoreCase = true) ||
                            record.string("entityType").contains(query, ignoreCase = true) ||
                            record.getValue("observations").jsonArray.any { it.jsonPrimitive.content.contains(query, ignoreCase = true) }
                    })
                }
                else -> error("Unknown memory tool")
            }
        }
    }
}
