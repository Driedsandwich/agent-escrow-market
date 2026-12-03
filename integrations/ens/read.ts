import assert from 'node:assert/strict'
import { isAddressEqual, zeroAddress } from 'viem'
import { run } from '../rpc.js'
import {
  agentIdFromText, connectEns, ensip25Key, identityAbi, identityKey, metadataKeys, registryAbi, treasuryKey,
} from './common.js'
import { ens } from './deployments.js'

await run(async () => {
  const rpc = await connectEns()
  const { parent, label, actors, client, ownerOf, textRecord } = rpc
  const [parentEntry, parentForward, parentResolver, subregistry] = await Promise.all([
    ownerOf(ens.ethRegistry, label),
    rpc.forward(parent),
    client.readContract({ address: ens.ethRegistry, abi: registryAbi, functionName: 'getResolver', args: [label] }),
    rpc.subregistry(),
  ])
  assert.notEqual(subregistry, zeroAddress, 'Missing UserRegistry')
  assert.ok(parentForward && isAddressEqual(parentForward, parentEntry.owner), 'Parent forward resolution failed')
  console.log(JSON.stringify({ parent, owner: parentEntry.owner, forward: parentForward, resolver: parentResolver, subregistry }, null, 2))

  for (const agent of actors) {
    const [{ owner, tokenId }, forward, reverse, resolver] = await Promise.all([
      ownerOf(subregistry, agent.label), rpc.forward(agent.name), rpc.reverse(agent.address),
      client.readContract({ address: subregistry, abi: registryAbi, functionName: 'getResolver', args: [agent.label] }),
    ])
    assert.ok(isAddressEqual(owner, agent.address), `Wrong owner for ${agent.name}`)
    assert.ok(forward && isAddressEqual(forward, agent.address), `Wrong forward address for ${agent.name}`)
    const keys: string[] = [...metadataKeys, identityKey]
    if (agent.label === 'requester') keys.push(treasuryKey)
    const text = Object.fromEntries(await Promise.all(keys.map(async key => [key, await textRecord(agent.name, key)])))
    for (const key of metadataKeys) assert.ok(text[key], `Missing ${key} for ${agent.name}`)
    assert.equal(text['aem.role'], agent.role)

    let identity
    if (text[identityKey]) {
      const agentId = agentIdFromText(text[identityKey])
      const key = ensip25Key(agentId)
      const reg = { address: ens.identityRegistry, abi: identityAbi, args: [agentId] } as const
      const [attested, registryOwner, uri] = await Promise.all([
        textRecord(agent.name, key),
        client.readContract({ ...reg, functionName: 'ownerOf' }),
        client.readContract({ ...reg, functionName: 'tokenURI' }),
      ])
      assert.ok(attested, `Missing ENSIP-25 attestation for ${agent.name}`)
      assert.ok(isAddressEqual(registryOwner, owner), `ERC-8004 owner differs for ${agent.name}`)
      text[key] = attested
      const prefix = 'data:application/json;base64,'
      let registryClaim: 'confirmed' | 'external URI' = 'external URI'
      if (uri.startsWith(prefix)) {
        const registration = JSON.parse(Buffer.from(uri.slice(prefix.length), 'base64').toString('utf8')) as {
          services?: { name: string; endpoint: string }[]
        }
        assert.ok(registration.services?.some(service => service.name === 'ENS' && service.endpoint === agent.name),
          `ERC-8004 metadata does not claim ${agent.name}`)
        registryClaim = 'confirmed'
      }
      identity = { registry: ens.identityRegistry, agentId: agentId.toString(), owner: registryOwner, registryClaim }
    }
    console.log(JSON.stringify({
      name: agent.name, owner, tokenId: tokenId.toString(), resolver, forward, reverse, text, identity,
    }, null, 2))
  }
})
