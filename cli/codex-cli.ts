import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { cleanText, errorMessage, minimumNumbers, type DetectionOptions, type Sample } from '@lmfpd/shared/detect-request'
import { parseNumbers } from '@lmfpd/shared/fingerprint-core.js'
import type { Challenge } from '@lmfpd/shared/types'

const metadataFallback = /^Model metadata for `[^`\r\n]+` not found\. Defaulting to fallback metadata; this can degrade performance and cause issues\.$/
const ignoredSettings = /^Codex is ignoring \d+ unrecognized configuration settings?\. Check for typos or deprecated settings\.(?=\r?\n|$)/
const profileSuffix = '.config.toml'
const validProfile = /^[a-zA-Z0-9_-]+$/
const codexHome = () => process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), '.codex')

// Codex can start with base settings if the requested file is missing. Check the
// whole selection before launching any processes. Leave TOML and auth to Codex.
export async function selectCodexProfiles(selection: string[] | 'all' | 'list'): Promise<string[]> {
  let profiles: string[]
  if (Array.isArray(selection)) {
    if (selection.some(name => !validProfile.test(name))) {
      throw new Error('Use a nonempty Codex profile name with letters, digits, underscores or hyphens. See fpd -L.')
    }
    const seen = new Set<string>()
    profiles = selection.filter(name => {
      const key = process.platform === 'win32' ? name.toLowerCase() : name
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  } else {
    const files = await readdir(codexHome(), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    profiles = files.filter(file => file.isFile() && file.name.endsWith(profileSuffix))
      .map(file => file.name.slice(0, -profileSuffix.length)).filter(name => validProfile.test(name)).sort()
    if (!profiles.length && selection === 'all') throw new Error('No Codex profiles found. Check CODEX_HOME or ~/.codex.')
  }
  for (const profile of profiles) await checkProfile(profile)
  return profiles
}

async function checkProfile(profile: string) {
  const file = await stat(join(codexHome(), profile + profileSuffix)).catch(() => undefined)
  if (!file?.isFile()) throw new Error(`Cannot find Codex profile "${profile}". Run fpd -L to list local profiles.`)
}

export async function codexExecutable(command: string) {
  if (process.platform !== 'win32') return command
  if (command === 'codex') {
    for (const entry of (process.env.PATH ?? '').split(delimiter)) {
      const directory = entry.replace(/^"(.*)"$/, '$1')
      if (!isAbsolute(directory)) continue
      const path = join(directory, 'codex.exe')
      if ((await stat(path).catch(() => undefined))?.isFile()) return path
    }
  } else if (command.toLowerCase().endsWith('.exe')) return command
  throw new Error('Windows requires a native codex.exe on PATH or --codex-cli-path pointing to it. npm .cmd shims are unsupported.')
}

interface ProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function requestCodexCliSample(
  executable: string,
  profile: string | undefined,
  options: Pick<DetectionOptions, 'config' | 'strict' | 'timeoutMs'>,
  challenge: Challenge,
  signal: AbortSignal,
  update: (sample: Sample) => void,
): Promise<Sample> {
  const sample: Sample = {
    state: 'waiting', text: '', rawText: '', count: 0,
    expectedCount: challenge.expected_count, startedAt: Date.now(),
  }
  const report = () => update({ ...sample })
  report()
  let directory = ''
  try {
    signal.throwIfAborted()
    directory = await mkdtemp(join(tmpdir(), 'fpd-codex-cli-'))
    const args = [
      'exec', '--json', '--skip-git-repo-check',
      '--sandbox', 'read-only', '--color', 'never', '--cd', directory,
      '-c', 'tools.web_search=false',
    ]
    if (profile) {
      await checkProfile(profile)
      args.push(`--profile=${profile}`)
    } else args.push('--strict-config')
    if (options.config.model) args.push('--model', options.config.model)
    if (options.config.effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(options.config.effort)}`)
    args.push('-')
    const env = process.env.CODEX_HOME ? { ...process.env, CODEX_HOME: codexHome() } : process.env
    signal.throwIfAborted()
    const child = spawn(executable, args, { cwd: directory, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', timedOut = false, exited = false
    let killTimer: NodeJS.Timeout | undefined
    const stop = () => {
      if (exited) return
      child.kill('SIGTERM')
      killTimer ??= setTimeout(() => { if (!exited) child.kill('SIGKILL') }, 2000)
      killTimer.unref()
    }
    const timer = options.timeoutMs > 0 ? setTimeout(() => { timedOut = true; stop() }, options.timeoutMs) : undefined
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    child.stdin.on('error', () => {})
    child.stdin.end(challenge.prompt)
    let result: ProcessResult
    try {
      const [code, processSignal] = await once(child, 'close')
      result = { code, signal: processSignal, stdout, stderr, timedOut }
    } finally {
      exited = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      signal.removeEventListener('abort', stop)
    }

    let finalText = '', turnStarted = false, turnCompleted = false
    const errors: string[] = []
    const warnings = new Set<string>()
    for (const [index, line] of result.stdout.split('\n').entries()) {
      if (!line.trim()) continue
      let event: Record<string, unknown>
      try { event = record(JSON.parse(line)) } catch {
        errors.push(`Invalid JSON on stdout line ${index + 1}.`)
        continue
      }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
        sample.transportSessionId = event.thread_id
      } else if (event.type === 'turn.started') {
        turnStarted = true
      } else if (event.type === 'turn.completed') {
        turnCompleted = true
      } else if (event.type === 'turn.failed') {
        const detail = record(event.error)
        errors.push(cleanText(typeof detail.message === 'string' ? detail.message : 'Codex CLI turn failed.'))
      } else if (event.type === 'error') {
        errors.push(cleanText(typeof event.message === 'string' ? event.message : 'Codex CLI reported an error.'))
      } else if (event.type === 'item.completed') {
        const item = record(event.item)
        if (item.type === 'agent_message' && typeof item.text === 'string') finalText = item.text
        else if (item.type === 'reasoning') continue
        else if (item.type === 'error') {
          const message = typeof item.message === 'string' ? item.message : 'Codex CLI item failed.'
          // Match normal codex -p startup. Codex reports these advisories as error items.
          // Only keep the summary of ignored settings since details include local paths.
          const advisory = metadataFallback.test(message) ? message : ignoredSettings.exec(message)?.[0]
          if (profile && !turnStarted && !turnCompleted && advisory) warnings.add(cleanText(advisory))
          else errors.push(cleanText(message))
        } else errors.push(`Unexpected Codex CLI item type: ${String(item.type ?? 'missing')}.`)
      }
    }
    if (warnings.size) sample.transportWarning = [...warnings].join(' ')
    const numbers = parseNumbers(finalText) as number[]
    sample.rawText = finalText
    sample.text = finalText
    sample.count = numbers.length
    if (signal.aborted) throw new Error('Cancelled.')
    if (result.timedOut) throw new Error(`Timed out after ${options.timeoutMs / 1000}s waiting for codex exec.`)
    // Put the cause first in narrow terminals. TOML source lines can contain credentials.
    const configError = /Error loading config\.toml:\s*([^\r\n]+\.toml):(\d+):(\d+): ([^\r\n]+)/.exec(result.stderr)
    if (result.code !== 0 && configError) {
      const [, file, line, column, detail] = configError
      throw new Error(`Codex config: ${detail} (${file}:${line}:${column})`)
    }
    if (result.code !== 0) errors.unshift(`codex exec exited with status ${result.code ?? result.signal ?? 'unknown'}.`)
    if (!turnCompleted) errors.push('Codex CLI did not complete its turn.')
    if (!finalText) errors.push('Codex CLI returned no final agent message.')
    if (errors.length && result.stderr.trim()) errors.push(result.stderr.trim())
    if (errors.length) throw new Error([...new Set(errors)].join(' '))

    if (!options.strict && numbers.length >= challenge.expected_count) {
      sample.text = numbers.slice(0, challenge.expected_count).join(', ')
      sample.count = challenge.expected_count
      sample.state = numbers.length > challenge.expected_count ? 'truncated' : 'complete'
    } else sample.state = 'complete'
    if (sample.count < minimumNumbers(challenge.expected_count)) {
      throw new Error(`Too few valid numbers: ${sample.count}; need at least ${minimumNumbers(challenge.expected_count)}.`)
    }
  } catch (error) {
    sample.state = signal.aborted ? 'cancelled' : 'failed'
    sample.error = signal.aborted ? 'Cancelled.' : errorMessage(error, options.config.apiKey)
  } finally {
    sample.finishedAt = Date.now()
    report()
    if (directory) await rm(directory, { recursive: true, force: true })
  }
  return { ...sample }
}
