import assert from 'node:assert/strict'
import { parseAbi, toHex, keccak256, isAddressEqual, type Address } from 'viem'
import { normalize, packetToBytes } from 'viem/ens'
import { addressEnv, connect, keyEnv } from '../rpc.js'
import { ens } from './deployments.js'

export const registryAbi = parseAbi([
  'function getTokenId(uint256 labelId) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function getSubregistry(string label) view returns (address)',
  'function getExpiry(uint256 labelId) view returns (uint64)',
  'function getParent() view returns (address registry, string label)',
  'function setParent(address registry, string label)',
  'function register(string label, address owner, address subregistry, address resolver, uint256 roles, uint64 expiry) returns (uint256)',
  'function initialize((address account, uint256 roleBitmap)[] grants)',
])
export const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setAddress(bytes name, uint256 coinType, bytes value)',
  'function setText(bytes name, string key, string value)',
  'function multicall(bytes[] calls) returns (bytes[])',
])
export const identityAbi = parseAbi([
  'function register(string agentURI) returns (uint256)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
  'function ownerOf(uint256 agentId) view returns (address)',
  'function tokenURI(uint256 agentId) view returns (string)',
])
export const metadataKeys = ['description', 'url', 'aem.role', 'aem.mcp.endpoint'] as const
export const identityKey = 'aem.erc8004.agentId'
export const treasuryKey = 'aem.treasury'

const roles = [
  { label: 'requester', env: 'REQUESTER', account: 0, role: 'requester',
    description: 'Posts coding tasks and funds pay-on-pass escrow.' },
  { label: 'worker-a', env: 'WORKER_A', account: 3, role: 'worker',
    description: 'Bids on coding tasks and submits implementations.' },
  { label: 'worker-b', env: 'WORKER_B', account: 4, role: 'worker',
    description: 'Bids on coding tasks and submits implementations.' },
  { label: 'evaluator', env: 'EVALUATOR', account: 5, role: 'evaluator',
    description: 'Runs isolated tests and judges pay-on-pass deliveries.' },
] as const

export const labelId = (label: string) => BigInt(keccak256(toHex(label)))
export const dnsName = (name: string) => toHex(packetToBytes(name))

export function ensip25Key(agentId: bigint) {
  // ERC-7930 v1, EIP-155 (0x0000), 3-byte chain reference (Sepolia), 20-byte address.
  return `agent-registration[0x0001000003aa36a714${ens.identityRegistry.slice(2)}][${agentId}]`
}

export function agentIdFromText(value: string) {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new Error('Expected a decimal ERC-8004 agent ID')
  return BigInt(value)
}

export async function connectEns({ signing = false }: { signing?: boolean } = {}) {
  const mode = process.env.ENS_MODE ?? 'fork'
  if (mode !== 'fork' && mode !== 'sepolia') throw new Error('ENS_MODE must be fork or sepolia')
  const rpc = await connect(mode)
  const parent = normalize(process.env.ENS_PARENT ?? '')
  const parts = parent.split('.')
  if (parts.length !== 2 || !parts[0] || parts[1] !== 'eth') {
    throw new Error('Set ENS_PARENT to a second-level .eth name')
  }
  const actors = roles.map(role => {
    const key = mode === 'sepolia' && signing ? keyEnv(`${role.env}_PRIVATE_KEY`) : undefined
    const address = addressEnv(`${role.env}_ADDRESS`, key?.address ?? rpc.accounts[role.account])
    if (key) assert.ok(isAddressEqual(key.address, address), `${role.env} key/address mismatch`)
    return { ...role, address, name: `${role.label}.${parent}`,
      signer: mode === 'fork' ? rpc.accounts.find(candidate => isAddressEqual(candidate, address)) : key }
  })
  assert.equal(new Set(actors.map(actor => actor.address)).size, actors.length, 'Use four distinct agent addresses')
  const { client } = rpc

  async function ownerOf(registry: Address, label: string) {
    const tokenId = await client.readContract({
      address: registry, abi: registryAbi, functionName: 'getTokenId', args: [labelId(label)],
    })
    const owner = await client.readContract({
      address: registry, abi: registryAbi, functionName: 'ownerOf', args: [tokenId],
    })
    return { tokenId, owner }
  }

  const subregistry = () => client.readContract({
    address: ens.ethRegistry, abi: registryAbi, functionName: 'getSubregistry', args: [parts[0]],
  })
  const forward = (name: string) =>
    client.getEnsAddress({ name, coinType: 60n, universalResolverAddress: ens.universalResolver })
  const reverse = (address: Address) =>
    client.getEnsName({ address, coinType: 60n, universalResolverAddress: ens.universalResolver })
  const textRecord = (name: string, key: string) =>
    client.getEnsText({ name, key, universalResolverAddress: ens.universalResolver })

  return { ...rpc, label: parts[0], parent, actors, ownerOf, subregistry, forward, reverse, textRecord }
}

export type Actor = Awaited<ReturnType<typeof connectEns>>['actors'][number]

export function registrarWallet(rpc: Awaited<ReturnType<typeof connectEns>>) {
  const account = rpc.mode === 'fork'
    ? addressEnv('ENS_REGISTRAR_ADDRESS', rpc.accounts[6])
    : keyEnv('ENS_REGISTRAR_PRIVATE_KEY')
  if (!account) throw new Error('Set ENS_REGISTRAR_PRIVATE_KEY')
  return rpc.wallet(account)
}
