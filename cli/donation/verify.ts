import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { json } from '../../holdout/shared'
import { saveJson, sha256 } from '../storage'

// The job identifies the run. Both delivery paths use the same attestation and routing checks.
const args = process.argv.slice(2)
const link = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(args[0])
const [repo, signer, run, job, out] = link ? [link[1], args[1], link[2], link[3], args[2]] : args.slice(1)
const file = link ? args[3] : args[0]
assert(out && /^[\w.-]+\/[\w.-]+$/.test(repo) && /^[a-f\d]{40}$/.test(signer) && /^\d+$/.test(run) && /^\d+$/.test(job),
  'Usage: bun cli/donation/verify.ts JOB_URL SIGNER_SHA NEW_DIRECTORY [ARCHIVE]')
const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8' })
const source = JSON.parse(gh('api', 'repos/' + repo + '/actions/runs/' + run))
const { id: repoId, owner, full_name: currentName } = source.repository
assert.equal(currentName.toLowerCase(), repo.toLowerCase(), 'Supply the current donor repository name')
assert(Number.isSafeInteger(repoId) && Number.isSafeInteger(owner.id))
assert.equal(source.run_attempt, 1)
assert.equal(source.conclusion, 'success')
const workflow = 'Ikaleio/dubias/.github/workflows/donate.yml'
assert(source.referenced_workflows.some((w: any) => w.sha === signer && w.path === workflow + '@' + signer))
const record = JSON.parse(gh('api', 'repos/' + repo + '/actions/jobs/' + job))
assert.equal(String(record.run_id), run)
assert.equal(record.conclusion, 'success')
await mkdir(out)
if (!file) gh('run', 'download', run, '--repo', repo, '--name', 'donation-' + run + '-' + job, '--dir', out)
const archive = file ? resolve(file) : resolve(out, 'donation.tar.zst')
const digest = sha256(await readFile(archive))
// --repo also checks the mutable repository URI. Query within the current
// owner, then require BOTH immutable IDs and the original run in one certificate.
const evidence = JSON.parse(gh('attestation', 'verify', archive, '--owner', owner.login,
  '--signer-workflow', workflow, '--signer-digest', signer, '--source-digest', source.head_sha,
  '--deny-self-hosted-runners', '--format', 'json'))
const match = evidence.find(({ verificationResult: result }: any) => {
  const certificate = result.signature.certificate
  return certificate.sourceRepositoryIdentifier === String(repoId) &&
    certificate.sourceRepositoryOwnerIdentifier === String(owner.id) &&
    /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(certificate.sourceRepositoryURI) &&
    certificate.runInvocationURI === certificate.sourceRepositoryURI + '/actions/runs/' + run + '/attempts/1' &&
    certificate.runnerEnvironment === 'github-hosted' &&
    result.statement.subject.some((s: any) => s.digest.sha256 === digest)
})
assert(match, 'Expected the registered repository ID, owner ID and invocation on a GitHub-hosted runner')
const signedName = match.verificationResult.signature.certificate.sourceRepositoryURI.slice('https://github.com/'.length)
execFileSync('tar', ['--zstd', '-xf', archive, '-C', out])
const dir = join(out, 'donation')
const plan = await json(join(dir, 'plan.json'))
assert.equal(plan.caller, signedName)
assert.equal(plan.commit, source.head_sha)
assert.equal(plan.run, run)
assert.equal(plan.job, job)
assert.equal(plan.attempt, '1')
assert.equal(plan.signer, signer)
const { inspect } = await import('./inspect')
const report = await inspect(dir)
if (plan.schema === 2) await saveJson(join(out, 'report.json'), report)
else assert.deepEqual(report, await json(join(dir, 'report.json')))
console.log('Verified', { digest, repo, signedName, repoId, signer, run, job, ...report })
const { review } = await import('./review')
await review(dir)
