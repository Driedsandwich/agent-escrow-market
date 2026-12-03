import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import {
  encodeFunctionData, erc20Abi, isAddressEqual, isHex, parseAbi, toHex, keccak256, zeroAddress,
  type Address, type Hex,
} from 'viem'
import { run } from '../rpc.js'
import { connectEns, dnsName, labelId, registrarWallet, registryAbi, resolverAbi } from './common.js'
import { ens } from './deployments.js'

const registrarAbi = parseAbi([
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)',
  'function commitmentAt(bytes32 commitment) view returns (uint64)',
  'function commit(bytes32 commitment)',
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function MAX_COMMITMENT_AGE() view returns (uint64)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)',
])
const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes initialization) returns (address)',
  'function predictProxyAddress(address sender, uint256 salt) view returns (address)',
])
const mintAbi = parseAbi(['function mint(address to, uint256 amount)'])
const addrRole = 1n
const textRole = 1n << 4n
const resolverRoles = addrRole | textRole | ((addrRole | textRole) << 128n)
const registryRootRoles = (1n << 0n) | (1n << 8n) // registrar and set parent
const childRoles = (1n << 24n) | (1n << 152n) | (1n << 156n) // set resolver, its admin, transfer admin
const duration = 31_536_000n
const referrer = toHex(0n, { size: 32 })

await run(async () => {
  const rpc = await connectEns()
  const { client, actors, label, parent, receipt, ownerOf } = rpc
  const wallet = registrarWallet(rpc)
  const owner = wallet.account.address
  const registrar = { address: ens.registrar, abi: registrarAbi }
  if (await client.getCode({ address: owner })) {
    throw new Error('Use a registrar EOA without delegated code or start the supplied Anvil fork command')
  }
  console.log(`Parent=${parent} registrar=${ens.registrar} owner=${owner}`)

  const existing = await ownerOf(ens.ethRegistry, label)
  if (!isAddressEqual(existing.owner, owner)) {
    const available = await client.readContract({ ...registrar, functionName: 'isAvailable', args: [label] })
    assert.ok(available, `${parent} is unavailable to this registrant`)
  }

  async function proxy(description: string, scope: string, implementation: Address, init: Hex) {
    const salt = BigInt(keccak256(toHex(`agent-escrow-market.ens.v1:${implementation}:${scope}`)))
    const factory = { address: ens.factory, abi: factoryAbi }
    const address = await client.readContract({
      ...factory, functionName: 'predictProxyAddress', args: [owner, salt],
    })
    if (!await client.getCode({ address })) {
      await receipt(description, await wallet.writeContract({
        ...factory, functionName: 'deployProxy', args: [implementation, salt, init],
      }))
    }
    console.log(`${description} address=${address}`)
    return address
  }

  async function resolverFor(name: string, holder: Address) {
    const grants = [{ account: holder, roleBitmap: resolverRoles }]
    if (!isAddressEqual(holder, owner)) grants.push({ account: owner, roleBitmap: addrRole | textRole })
    return proxy(`Deploy resolver for ${name}`, `${name}:${holder.toLowerCase()}`, ens.resolverImplementation,
      encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [grants, []] }))
  }

  const parentResolver = await resolverFor(parent, owner)
  const children = await proxy('Deploy UserRegistry', parent, ens.registryImplementation,
    encodeFunctionData({
      abi: registryAbi, functionName: 'initialize',
      args: [[{ account: owner, roleBitmap: registryRootRoles }]],
    }))

  if (!isAddressEqual(existing.owner, owner)) {
    const secret = process.env.ENS_COMMIT_SECRET || toHex(randomBytes(32))
    if (!isHex(secret) || secret.length !== 66) throw new Error('ENS_COMMIT_SECRET must be 32 bytes of hex')
    const quote = () => client.readContract({
      ...registrar, functionName: 'getRegisterPrice', args: [label, duration, ens.mockUsdc],
    })
    const [baseQuote, premiumQuote] = await quote()
    console.log(`Initial quote base=${baseQuote} premium=${premiumQuote} MockUSDC base units`)
    const [min, max, commitment] = await Promise.all([
      client.readContract({ ...registrar, functionName: 'MIN_COMMITMENT_AGE' }),
      client.readContract({ ...registrar, functionName: 'MAX_COMMITMENT_AGE' }),
      client.readContract({
        ...registrar, functionName: 'makeCommitment',
        args: [label, owner, secret, children, parentResolver, duration, referrer],
      }),
    ])
    const committedAt = () => client.readContract({
      ...registrar, functionName: 'commitmentAt', args: [commitment],
    })
    let timestamp = await committedAt()
    if (timestamp === 0n || (await client.getBlock()).timestamp >= timestamp + max) {
      await receipt('Commit parent .eth name', await wallet.writeContract({
        ...registrar, functionName: 'commit', args: [commitment],
      }))
      timestamp = await committedAt()
    }
    assert.ok(timestamp > 0n, 'Commitment was not recorded')
    const earliest = timestamp + min
    console.log(`Commitment window min=${min}s max=${max}s earliest=${earliest}`)
    if (rpc.mode === 'fork') {
      await rpc.mineAfter(earliest)
      console.log(`Anvil reached commitment age ${(await client.getBlock()).timestamp - timestamp}s`)
    } else {
      while ((await client.getBlock()).timestamp < earliest) await setTimeout(4_000)
    }
    const [base, premium] = await quote()
    const cost = base + premium
    console.log(`Registration cost=${cost} MockUSDC base units (6 decimals)`)
    const balance = await client.readContract({
      address: ens.mockUsdc, abi: erc20Abi, functionName: 'balanceOf', args: [owner],
    })
    if (balance < cost) {
      await receipt('Mint registration MockUSDC', await wallet.writeContract({
        address: ens.mockUsdc, abi: mintAbi, functionName: 'mint', args: [owner, cost - balance],
      }))
    }
    const allowance = await client.readContract({
      address: ens.mockUsdc, abi: erc20Abi, functionName: 'allowance', args: [owner, ens.registrar],
    })
    if (allowance < cost) {
      await receipt('Approve registrar fee', await wallet.writeContract({
        address: ens.mockUsdc, abi: erc20Abi, functionName: 'approve', args: [ens.registrar, cost],
      }))
    }
    await receipt('Register parent .eth name', await wallet.writeContract({
      ...registrar, functionName: 'register',
      args: [label, owner, secret, children, parentResolver, duration, ens.mockUsdc, referrer],
    }))
  }

  const [parentEntry, onChainResolver, subregistry, [linkedRegistry, linkedLabel], expiry] = await Promise.all([
    ownerOf(ens.ethRegistry, label),
    client.readContract({ address: ens.ethRegistry, abi: registryAbi, functionName: 'getResolver', args: [label] }),
    rpc.subregistry(),
    client.readContract({ address: children, abi: registryAbi, functionName: 'getParent' }),
    client.readContract({ address: ens.ethRegistry, abi: registryAbi, functionName: 'getExpiry', args: [labelId(label)] }),
  ])
  assert.ok(isAddressEqual(parentEntry.owner, owner), `Unexpected parent owner for ${parent}`)
  assert.ok(isAddressEqual(onChainResolver, parentResolver) && isAddressEqual(subregistry, children),
    `${parent} is already configured with different contracts`)
  if (!isAddressEqual(linkedRegistry, ens.ethRegistry) || linkedLabel !== label) {
    await receipt('Link UserRegistry to .eth parent', await wallet.writeContract({
      address: children, abi: registryAbi, functionName: 'setParent', args: [ens.ethRegistry, label],
    }))
  }

  async function setAddress(name: string, resolver: Address, address: Address) {
    const before = await rpc.forward(name)
    if (!before || !isAddressEqual(before, address)) {
      await receipt(`Set forward address for ${name}`, await wallet.writeContract({
        address: resolver, abi: resolverAbi, functionName: 'setAddress', args: [dnsName(name), 60n, address],
      }))
    }
  }

  await setAddress(parent, parentResolver, owner)
  for (const actor of actors) {
    const resolver = await resolverFor(actor.name, actor.address)
    const { owner: current } = await ownerOf(children, actor.label)
    if (current === zeroAddress) {
      await receipt(`Register ${actor.name}`, await wallet.writeContract({
        address: children, abi: registryAbi, functionName: 'register',
        args: [actor.label, actor.address, zeroAddress, resolver, childRoles, expiry],
      }))
    } else {
      assert.ok(isAddressEqual(current, actor.address), `Unexpected owner for ${actor.name}`)
      const actualResolver = await client.readContract({
        address: children, abi: registryAbi, functionName: 'getResolver', args: [actor.label],
      })
      assert.ok(isAddressEqual(actualResolver, resolver), `Unexpected resolver for ${actor.name}`)
    }
    await setAddress(actor.name, resolver, actor.address)
    const resolved = await rpc.forward(actor.name)
    assert.ok(resolved && isAddressEqual(resolved, actor.address), `Forward check failed for ${actor.name}`)
    console.log(`${actor.name} owner=${actor.address} forward=${resolved}`)
  }
})
