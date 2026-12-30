import { execFileSync } from 'node:child_process'
import { access, cp, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json, root } from '../../holdout/shared'
import { summarize, type RunInfo } from './batch'

interface Attestation { verificationResult: { signature: { certificate: { buildSignerDigest: string; runInvocationURI: string } } } }
const workflow = 'Ikaleio/dubias/.github/workflows/attested-sampling.yml'

function command(name: string, ...args: string[]) {
  try { return execFileSync(name, args, { encoding: 'utf8', cwd: root, stdio: 'pipe' }) }
  catch (error) { throw new Error(`${name} ${args.slice(0, 2).join(' ')} failed: ${(error as { stderr?: string }).stderr?.trim() || String(error)}`) }
}

async function verify(url = '') {
  const link = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)/.exec(url)
  if (!link) throw new Error('Usage: bun cli/attested/verify.ts https://github.com/OWNER/REPO/actions/runs/RUN_ID')
  const [, repo, run] = link

  const download = await mkdtemp(join(tmpdir(), 'attested-'))
  try {
    command('gh', 'run', 'download', run, '--repo', repo, '--pattern', 'attested-*', '--dir', download)
    for (const name of await readdir(download)) {
      const archive = join(download, name, 'attested.tar.zst')
      const [{ verificationResult }]: Attestation[] = JSON.parse(command('gh', 'attestation', 'verify', archive, '--repo', repo,
        '--signer-workflow', workflow, '--deny-self-hosted-runners', '--format', 'json'))
      const { buildSignerDigest: sampler, runInvocationURI: invocation } = verificationResult.signature.certificate
      if (!invocation.includes(`/actions/runs/${run}/`)) throw new Error(`${name} was signed in another run: ${invocation}`)
      // GitHub also resolves commits of forks through this repository, so the workflow path alone proves nothing.
      try { command('git', 'merge-base', '--is-ancestor', sampler, 'HEAD') }
      catch { throw new Error(`${name} was signed by sampler ${sampler}, which is not in the history of your checkout. Pull main; if it is still missing, reject the batch.`) }

      command('tar', '--zstd', '-xf', archive, '-C', join(download, name))
      const content = join(download, name, 'attested')
      const info: RunInfo = await json(join(content, 'run.json'))
      const { model, source, created_at } = await json(join(content, 'reference/manifest.json'))
      const batch = [model.id, source.channel.replaceAll('/', '-'), info.effort, created_at.slice(0, 10).replaceAll('-', '')].join('-')
      const destination = join('data/collections', batch)
      if (await access(join(root, destination)).then(() => true, () => false)) throw new Error(`${destination} already exists. Move it away to unpack this run.`)
      await cp(content, join(root, destination), { recursive: true })
      await rename(archive, join(root, destination, batch + '.tar.zst')).catch(() => cp(archive, join(root, destination, batch + '.tar.zst')))

      console.log(`\nSignature OK: ${repo} run ${run}, sampler ${sampler.slice(0, 8)}`)
      console.log(`${info.platform} (${info.auth}): asked for ${info.model}, answered as ${info.served_model ?? info.response_model}`)
      if (info.deployment && !info.served_model && !info.response_model.startsWith(info.model)) console.log('Azure reported only the deployment name. The model itself is unconfirmed.')
      console.log(`Endpoint: ${source.endpoint}`)
      const sets = await summarize(join(root, destination))
      console.table(sets.map(({ set, accepted, planned, attempts }) => ({ set, answers: `${accepted}/${planned}`, attempts })))
      for (const { set, errors } of sets) for (const error of errors) console.log(`${set}: ${error}`)
      console.log(`Next:\n  bun run enroll ${destination}/reference --data-dir ./data --dry-run\n  bun cli/attested/import-holdout.ts ${destination}   # after retraining`)
    }
  } finally { await rm(download, { recursive: true, force: true }) }
}
await verify(process.argv[2]).catch((error: Error) => { console.error(error.message); process.exitCode = 1 })
