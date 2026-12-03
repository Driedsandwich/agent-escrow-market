import assert from 'node:assert/strict'
import { encodeFunctionData, isAddressEqual, parseAbi, parseEventLogs, zeroAddress, type Hex } from 'viem'
import { addressEnv, run } from '../rpc.js'
import {
  agentIdFromText, connectEns, dnsName, ensip25Key, identityAbi, identityKey,
  registrarWallet, registryAbi, resolverAbi, treasuryKey, type Actor,
} from './common.js'
import { ens } from './deployments.js'

const reverseAbi = parseAbi(['function setName(string name) returns (bytes32)'])
const registrationMime = 'data:application/json;base64,'

function publicUrl(value: string | undefined, variable: string, protocols: string[]) {
  if (!value) throw new Error(`Set ${variable}`)
  const url = new URL(value)
  if (!protocols.includes(url.protocol) || url.username || url.password) {
    throw new Error(`${variable} must be a public URL with no credentials`)
  }
  return url.href
}

function identityUri(agent: Actor, endpoint: string) {
  const registration = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: agent.name,
    description: agent.description,
    services: [
      { name: 'ENS', endpoint: agent.name },
      { name: 'MCP', endpoint },
    ],
    active: true,
  }
  return registrationMime + Buffer.from(JSON.stringify(registration)).toString('base64')
}

await run(async () => {
  const rpc = await connectEns({ signing: true })
  const { client, actors, receipt, textRecord } = rpc
  const repo = publicUrl(process.env.PROJECT_REPO_URL, 'PROJECT_REPO_URL',
    rpc.mode === 'fork' ? ['https:', 'http:', 'file:'] : ['https:'])
  const registerIdentities = process.env.ENS_REGISTER_IDENTITIES === '1'
  if (registerIdentities && rpc.mode !== 'fork') throw new Error('Use existing ERC-8004 agent IDs on public Sepolia')
  const treasury = process.env.REQUESTER_TREASURY_ADDRESS ? addressEnv('REQUESTER_TREASURY_ADDRESS') : undefined
  if (treasury) assert.ok(await client.getCode({ address: treasury }), 'Requester treasury must be a contract')
  const registry = await rpc.subregistry()
  assert.notEqual(registry, zeroAddress, 'Run ens:register first')
  const identities = { address: ens.identityRegistry, abi: identityAbi }

  async function profile(agent: Actor) {
    const variable = `${agent.env}_MCP_URL`
    const endpoint = publicUrl(process.env[variable] ||
      (rpc.mode === 'fork' ? `http://127.0.0.1:8787/${agent.label}/mcp` : undefined),
    variable, ['https:', 'http:'])
    const { owner } = await rpc.ownerOf(registry, agent.label)
    assert.ok(isAddressEqual(owner, agent.address), `Unexpected owner for ${agent.name}`)
    const resolver = await client.readContract({
      address: registry, abi: registryAbi, functionName: 'getResolver', args: [agent.label],
    })
    assert.notEqual(resolver, zeroAddress, `Missing resolver for ${agent.name}`)
    const requestedId = process.env[`${agent.env}_AGENT_ID`]
    const previousId = await textRecord(agent.name, identityKey)
    if (requestedId && previousId && requestedId !== previousId) {
      throw new Error(`${agent.name} already attests agent ID ${previousId}`)
    }
    if ((requestedId || registerIdentities) && !agent.signer) {
      throw new Error(`An owner signer is required to attest the identity for ${agent.name}`)
    }
    return { agent, endpoint, resolver, id: requestedId || previousId }
  }
  const profiles = await Promise.all(actors.map(profile))

  for (const { agent, endpoint, resolver, id } of profiles) {
    const ownerWallet = agent.signer && rpc.wallet(agent.signer)
    const writer = ownerWallet || registrarWallet(rpc)
    const records = new Map([
      ['description', agent.description],
      ['url', repo],
      ['aem.role', agent.role],
      ['aem.mcp.endpoint', endpoint],
    ])
    if (agent.label === 'requester' && treasury) records.set(treasuryKey, treasury)

    let agentId = id ? agentIdFromText(id) : undefined
    const addingIdentity = agentId === undefined && registerIdentities
    if (addingIdentity) {
      assert.ok(ownerWallet)
      const result = await receipt(`Register ERC-8004 identity for ${agent.name}`, await ownerWallet.writeContract({
        ...identities, functionName: 'register', args: [identityUri(agent, endpoint)],
      }))
      const [registered] = parseEventLogs({
        abi: identityAbi, eventName: 'Registered',
        logs: result.logs.filter(log => isAddressEqual(log.address, ens.identityRegistry)),
      })
      assert.ok(registered, 'Missing ERC-8004 Registered event')
      agentId = registered.args.agentId
      console.log(`${agent.env}_AGENT_ID=${agentId}`)
    }
    if (agentId !== undefined && ownerWallet) {
      const identityOwner = await client.readContract({ ...identities, functionName: 'ownerOf', args: [agentId] })
      assert.ok(isAddressEqual(identityOwner, agent.address), `Unexpected ERC-8004 owner for ${agent.name}`)
      records.set(identityKey, agentId.toString())
      records.set(ensip25Key(agentId), '1')
    }

    const writes: Hex[] = []
    for (const [key, value] of records) {
      if (await textRecord(agent.name, key) !== value) {
        writes.push(encodeFunctionData({
          abi: resolverAbi, functionName: 'setText', args: [dnsName(agent.name), key, value],
        }))
      }
    }
    if (writes.length) {
      await receipt(`Write ${writes.length} text records for ${agent.name}`, await writer.writeContract({
        address: resolver, abi: resolverAbi, functionName: 'multicall', args: [writes],
      }))
    }
    for (const [key, value] of records) {
      assert.equal(await textRecord(agent.name, key), value, `${agent.name} text check failed for ${key}`)
      console.log(`${agent.name} ${key}=${value}`)
    }

    if (!ownerWallet) {
      console.log(`${agent.name} reverse write skipped (requires the address signer)`)
      continue
    }
    if (await rpc.reverse(agent.address) !== agent.name) {
      await receipt(`Set primary name for ${agent.address}`, await ownerWallet.writeContract({
        address: ens.reverseRegistrar, abi: reverseAbi, functionName: 'setName', args: [agent.name],
      }))
    }
    assert.equal(await rpc.reverse(agent.address), agent.name, 'Reverse confirmation failed')
    console.log(`${agent.address} reverse=${agent.name}`)
  }
})
