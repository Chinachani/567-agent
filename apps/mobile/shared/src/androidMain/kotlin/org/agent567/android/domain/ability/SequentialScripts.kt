package org.agent567.android.domain.ability

// Only these two programs can be submitted. Catalog data and tool arguments never enter JS source.
private val prelude = """
    import fs from 'node:fs'
    import crypto from 'node:crypto'
    import path from 'node:path'
    import { spawn, spawnSync } from 'node:child_process'
    import { createInterface } from 'node:readline'

    process.umask(0o077)
    if (Number(process.versions.node.split('.')[0]) < 24) process.exit(24)
    const root = path.resolve('.567-sequential-$SEQUENTIAL_VERSION')
    const runtime = path.join(root, 'runtime')
    const keyFile = path.join(root, 'private.pem')
    const fail = () => { throw Error() }
    process.on('uncaughtException', () => process.exit(1))
    process.on('unhandledRejection', () => process.exit(1))

    async function request(directory, args) {
        const modules = path.join(directory, 'node_modules')
        const server = path.join(modules, '@modelcontextprotocol/server-sequential-thinking/dist/index.js')
        const child = spawn(process.execPath, ['--permission', '--allow-fs-read=' + modules, server], {
            cwd: directory, stdio: ['pipe', 'pipe', 'ignore'],
            env: { DISABLE_THOUGHT_LOGGING: 'true' }, timeout: 15000
        })
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
        function send(method, id, params) {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n')
        }
        async function rpc(method, id, params) {
            send(method, id, params)
            const message = JSON.parse((await lines.next()).value)
            if (message.jsonrpc !== '2.0' || message.id !== id || message.error || !message.result) fail()
            return message.result
        }
        try {
            const init = await rpc('initialize', 1, {
                protocolVersion: '2025-11-25', capabilities: {},
                clientInfo: { name: '567-agent-android', version: '1' }
            })
            if (init.protocolVersion !== '2025-11-25' || !init.capabilities?.tools ||
                init.serverInfo?.name !== 'sequential-thinking-server' || init.serverInfo.version !== '$SEQUENTIAL_VERSION') fail()
            send('notifications/initialized', undefined, {})
            if (args === undefined) return await rpc('tools/list', 2, {})
            return await rpc('tools/call', 2, { name: '$SEQUENTIAL_TOOL', arguments: args })
        } finally {
            child.stdin.end()
        }
    }
""".trimIndent()

// Complete npm closure. npm ci verifies the tarballs against these SHA-512 values before use.
internal val sequentialInstallScript = prelude + "\n" + """
    const pins = [
        ['@modelcontextprotocol/server-sequential-thinking', '$SEQUENTIAL_VERSION', 'dO/PIoTN3gVmxEerEJ8MVoOhwkFNirzu0OUSdnL2ICBDyysyt83y/3RyRBYpIXpKsAO2dZ0k59UQ5ujYMqV7DQ=='],
        ['@modelcontextprotocol/core', '2.5.0', 'rnEcZtyZm/TLb0jmeeHpq4vRGFqUWjwx/6Jrlp3Bd41xAIDD6V27h8E+551bI6NjRIBybN74dUA5rWdKlKeD4A=='],
        ['@modelcontextprotocol/node', '2.1.2', 'IIcIqBpr6NCQQs5DgJTgvbSOAw+3iaR/uquqg+e0nXCdudfjPg/80x0TseUnQx14AUAtE4fsJCEpJKPyb6WPVA=='],
        ['@modelcontextprotocol/server', '2.5.0', '+dFfxiExDbgLF9rvHgEHbgXUwtl2aGjHNcnPZpnlakm8CSqGj6a47tOJhHAvyk2dwiwZurvtszEtmfrfn3iI5g=='],
        ['@hono/node-server', '2.1.11', 'KzKz9vl4vvr1vgLHamj+g5uonbrj5NwAdO3yzOS6cd2HjALVeOgTgeZOyAzNxejbkfOOPIcvuf/Tg8l1pEFLog=='],
        ['@opentelemetry/api', '1.9.1', 'gLyJlPHPZYdAk1JENA9LeHejZe1Ti77/pTeFm/nMXmQH/HFZlcS/O2XJB+L8fkbrNSqhdtlvjBVjxwUYanNH5Q=='],
        ['chalk', '5.6.2', '7NzBL0rN6fMUW+f7A6Io4h40qQlG+xGmtMxfbnH/K7TAtt8JQWVQK+6g0UXKMeVJoyV5EkkNsErQ8pVD3bLHbA=='],
        ['hono', '4.13.26', 'VHFrQfA69ha3J0bpxZ0P0GgoKVv6vMH6kmhYC5jmWfRrDt3z5GspR7UrCSyDAc63reI9VvsfdWvPUXjzNU3xYQ=='],
        ['zod', '4.6.7', 'g8W2D2kU6a8untc053fX1uVBKzM7yqAxW/3zwk83+6RyF2+SKOuV+c0wBDhUwzV1PaGapmZH+rmcUzPf+3CGwg==']
    ]
    fs.mkdirSync(root, {recursive: true})
    if (fs.realpathSync(root) !== root) fail()
    const stage = fs.mkdtempSync(path.join(root, 'install-'))
    const dependencies = {}
    const packages = {'': {dependencies}}
    for (const [name, version, hash] of pins) {
        dependencies[name] = version
        const tarball = name.split('/').pop() + '-' + version + '.tgz'
        packages['node_modules/' + name] = {
            version, resolved: 'https://registry.npmjs.org/' + name + '/-/' + tarball,
            integrity: 'sha512-' + hash
        }
    }
    try {
        fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({private: true, dependencies}))
        fs.writeFileSync(path.join(stage, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages}))
        const npm = spawnSync('npm', [
            'ci', '--ignore-scripts', '--no-bin-links', '--no-audit', '--no-fund',
            '--registry=https://registry.npmjs.org/', '--userconfig=/dev/null', '--globalconfig=' + path.join(stage, 'global.npmrc'),
            '--fetch-retries=1', '--fetch-timeout=30000'
        ], {cwd: stage, stdio: 'ignore', timeout: 100000})
        if (npm.status !== 0) throw Error()
        const list = await request(stage)
        if (list.tools?.length !== 1 || list.tools[0].name !== '$SEQUENTIAL_TOOL' || list.nextCursor) throw Error()
        if (!fs.existsSync(keyFile)) {
            const pair = crypto.generateKeyPairSync('ec', {namedCurve: 'prime256v1'})
            fs.writeFileSync(keyFile, pair.privateKey.export({type:'pkcs8', format:'pem'}), {flag:'wx'})
        }
        const key = crypto.createPublicKey(fs.readFileSync(keyFile)).export({type:'spki', format:'der'})
        const previous = stage + '-old'
        if (fs.existsSync(runtime)) fs.renameSync(runtime, previous)
        try {
            fs.renameSync(stage, runtime)
        } catch (error) {
            if (fs.existsSync(previous)) fs.renameSync(previous, runtime)
            throw error
        }
        fs.rmSync(previous, {recursive:true, force:true})
        console.log(JSON.stringify({publicKey: key.toString('base64'), tools: list.tools}))
    } finally {
        fs.rmSync(stage, {recursive:true, force:true})
    }
""".trimIndent()

internal val sequentialCallScript = prelude + "\n" + """
    const input = JSON.parse(fs.readFileSync(0, 'utf8'))
    const secret = crypto.diffieHellman({
        privateKey: crypto.createPrivateKey(fs.readFileSync(keyFile)),
        publicKey: crypto.createPublicKey({key: Buffer.from(input.publicKey, 'base64'), format:'der', type:'spki'})
    })
    const key = crypto.createHash('sha256').update(secret).digest()
    const data = Buffer.from(input.data, 'base64')
    const decoder = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    decoder.setAuthTag(data.subarray(-16))
    const args = JSON.parse(Buffer.concat([decoder.update(data.subarray(12, -16)), decoder.final()]))
    const result = await request(runtime, args)
    const iv = crypto.randomBytes(12)
    const encoder = crypto.createCipheriv('aes-256-gcm', key, iv)
    const output = encoder.update(JSON.stringify(result))
    console.log(Buffer.concat([iv, output, encoder.final(), encoder.getAuthTag()]).toString('base64'))
""".trimIndent()
