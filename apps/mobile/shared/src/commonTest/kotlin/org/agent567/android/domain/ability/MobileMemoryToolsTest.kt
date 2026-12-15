package org.agent567.android.domain.ability

import kotlinx.serialization.json.*
import org.agent567.android.core.auth.SecretStore
import kotlin.test.*

class MobileMemoryToolsTest {
    private val key = "account:7:memory"
    private val values = mutableMapOf<String, String>()
    private var writes = 0
    private val store = object : SecretStore {
        override fun get(key: String) = values[key]
        override fun put(key: String, value: String) {
            writes++
            values[key] = value
        }
        override fun remove(key: String) = fail("Memory tools must not remove storage keys")
    }

    private val people = """{"entities":[
        {"name":"Alice","entityType":"Person","observations":["中文"]},
        {"name":"Bob","entityType":"Person","observations":[]}
    ]}"""
    private val relationship = """{"relations":[{"from":"Alice","to":"Bob","relationType":"knows"}]}"""
    private val emptyGraph = Json.parseToJsonElement("""{"entities":[],"relations":[]}""")

    private fun call(name: String, input: String = "{}", storageKey: String = key): JsonElement {
        val result = MobileMemoryTools.call(name, Json.parseToJsonElement(input).jsonObject, store, storageKey)
        assertTrue(result.length <= 16_000)
        return Json.parseToJsonElement(result)
    }

    private fun JsonElement.items(name: String) = jsonObject.getValue(name).jsonArray

    private fun rejects(name: String, input: String) {
        val original = values.toMap()
        val before = writes
        val result = call(name, input)
        assertTrue("error" in result.jsonObject, result.toString())
        assertEquals(original, values)
        assertEquals(before, writes)
    }

    @Test fun advertisedToolsUseTheMcpArgumentNames() {
        val parameters = mapOf(
            "create_entities" to "entities", "create_relations" to "relations", "add_observations" to "observations",
            "delete_entities" to "entityNames", "delete_relations" to "relations", "delete_observations" to "deletions",
            "read_graph" to null, "open_nodes" to "names", "search_nodes" to "query",
        )
        assertEquals(parameters.size, MobileMemoryTools.tools.size)
        for (tool in MobileMemoryTools.tools) {
            val argument = parameters.getValue(tool.getValue("name").jsonPrimitive.content)
            val schema = tool.getValue("inputSchema").jsonObject
            assertEquals(listOfNotNull(argument), schema.items("required").map { it.jsonPrimitive.content })
            assertEquals(setOfNotNull(argument), schema.getValue("properties").jsonObject.keys)
            assertEquals(JsonPrimitive(false), schema["additionalProperties"])
        }
    }

    @Test fun createsSearchesOpensAndDeletesTheGraphWithoutDuplicatingFacts() {
        assertEquals(emptyGraph, call("read_graph"))
        assertEquals(0, writes)
        assertEquals(2, call("create_entities", people).jsonArray.size)
        assertTrue(call("create_entities", people).jsonArray.isEmpty())
        assertEquals(1, call("create_relations", relationship).jsonArray.size)
        assertTrue(call("create_relations", relationship).jsonArray.isEmpty())
        val addition = """{"observations":[{"entityName":"Alice","contents":["中文","Kotlin","Kotlin"]}]}"""
        val added = call("add_observations", addition).jsonArray.single()
        assertEquals(listOf(JsonPrimitive("Kotlin")), added.items("addedObservations").toList())
        assertTrue(call("add_observations", addition).jsonArray.single().items("addedObservations").isEmpty())
        val graph = call("read_graph")
        assertEquals(Json.parseToJsonElement(values.getValue(key)), graph)
        assertEquals(graph, call("search_nodes", """{"query":"person"}"""))
        assertEquals(graph, call("open_nodes", """{"names":["Bob","Alice"]}"""))
        val alice = call("open_nodes", """{"names":["Alice"]}""")
        assertEquals(1, alice.items("entities").size)
        assertTrue(alice.items("relations").isEmpty())
        for (query in listOf("aliCE", "中文", "kOTLin")) {
            assertEquals(alice, call("search_nodes", """{"query":"$query"}"""))
        }
        assertEquals(3, writes)
        call("delete_observations", """{"deletions":[{"entityName":"Alice","observations":["Kotlin"]}]}""")
        assertEquals(emptyGraph, call("search_nodes", """{"query":"kotlin"}"""))
        assertEquals(1, call("read_graph").items("relations").size)
        call("delete_relations", relationship)
        assertTrue(call("read_graph").items("relations").isEmpty())
        call("create_relations", relationship)
        call("delete_entities", """{"entityNames":["Bob"]}""")
        val remaining = call("read_graph")
        assertTrue(remaining.items("relations").isEmpty())
        assertEquals(JsonPrimitive("Alice"), remaining.items("entities").single().jsonObject["name"])
        call("delete_entities", """{"entityNames":["Alice"]}""")
        assertEquals(emptyGraph, call("read_graph"))
    }

    @Test fun storesOneGraphPerExactKeyAndReloadsAfterRemoval() {
        val other = "account:70:memory"
        call("create_entities", people)
        assertEquals(setOf(key), values.keys)
        val original = values.getValue(key)
        assertEquals(emptyGraph, call("read_graph", storageKey = other))
        call("create_entities", people.replace("Alice", "Anna"), other)
        assertEquals(setOf(key, other), values.keys)
        assertEquals(original, values[key])
        assertEquals(emptyGraph, call("search_nodes", """{"query":"Alice"}""", other))
        values.remove(key)
        assertEquals(emptyGraph, call("read_graph"))
        assertEquals(2, call("read_graph", storageKey = other).items("entities").size)
        assertTrue("error" in call("create_entities", people, " ").jsonObject)
        assertEquals(setOf(other), values.keys)
    }

    @Test fun invalidArgumentsAndConflictsCannotPartiallyApplyABatch() {
        call("create_entities", people)
        rejects("unsupported", "{}")
        rejects("read_graph", """{"key":"other"}""")
        rejects("create_entities", people.replace("中文", "conflicting"))
        rejects("create_entities", people.replace("\"中文\"", "true"))
        rejects("create_entities", people.replace("\"Bob\"", "\"   \""))
        rejects("create_entities", people.replace("中文", "x".repeat(1025)))
        rejects("search_nodes", """{"query":null}""")
        rejects("search_nodes", """{"query":"\uD800"}""")
        rejects("delete_entities", """{"entityNames":[]}""")
        rejects("delete_entities", """{"entityNames":["Alice",1]}""")
        rejects("create_relations", relationship.replace("Bob", "Missing"))
        rejects("add_observations", """{"observations":[
            {"entityName":"Alice","contents":["pending"]},{"entityName":"Missing","contents":["item"]}
        ]}""")
        assertEquals(emptyGraph, call("search_nodes", """{"query":"pending"}"""))
    }

    @Test fun quotedTextAndBracketsSurviveReloadAndAnObservationLimitFailure() {
        val original = """a "quoted" value with [[[[[brackets]]]]] and \slashes"""
        val notes = JsonArray(List(32) { JsonPrimitive("$original $it") })
        call("create_entities", """{"entities":[{"name":"test","entityType":"note","observations":$notes}]}""")
        rejects("add_observations", """{"observations":[{"entityName":"test","contents":["one more"]}]}""")
        assertEquals(notes, call("read_graph").items("entities").single().items("observations"))
    }

    @Test fun rejectsOversizedGraphsAndBatchesWithoutLosingExistingNotes() {
        call("create_entities", people)
        fun batch(start: Int, count: Int, size: Int): String {
            val contents = List(count) { JsonPrimitive("${start + it}${"x".repeat(size)}") }
            return """{"observations":[{"entityName":"Bob","contents":${JsonArray(contents)}}]}"""
        }
        rejects("add_observations", batch(0, 33, 1))
        rejects("add_observations", batch(0, 10, 900))
        call("add_observations", batch(0, 7, 1000))
        call("add_observations", batch(7, 7, 1000))
        rejects("add_observations", batch(14, 3, 1000))
        val bob = call("open_nodes", """{"names":["Bob"]}""").items("entities").single()
        assertEquals(14, bob.items("observations").size)
        assertEquals(3, writes)
    }

    @Test fun neverOverwritesUnreadableOrInconsistentStorage() {
        val duplicate = """{"name":"Alice","entityType":"Person","observations":[]}"""
        for (bad in listOf(
            "", "null", "{bad", "{}", "x".repeat(16_001), "[".repeat(7_000) + "]".repeat(7_000),
            """{"entities":[],"relations":[],"unknown":true}""",
            """{"entities":null,"entities":[],"relations":[]}""",
            """{"entities":[$duplicate,$duplicate],"relations":[]}""",
            """{"entities":[],"relations":[{"from":"Alice","to":"Bob","relationType":"knows"}]}""",
        )) {
            values[key] = bad
            rejects("read_graph", "{}")
            rejects("create_entities", people)
        }
    }

    @Test fun storageErrorsDoNotExposeTheKeyOrStoredContent() {
        val broken = object : SecretStore by store {
            override fun get(key: String): String? = throw IllegalArgumentException("$key private data")
        }
        val result = MobileMemoryTools.call("read_graph", buildJsonObject {}, broken, key)
        assertTrue("error" in Json.parseToJsonElement(result).jsonObject)
        assertFalse(key in result || "private data" in result)
        assertEquals(0, writes)
    }
}
