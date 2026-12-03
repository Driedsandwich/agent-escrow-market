import {
  createPublicClient, createWalletClient, getAddress, http, isAddressEqual, isHex,
  toHex, zeroAddress, type Address, type Hash, type TransactionReceipt,
} from 'viem'
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'

const localRpc = 'http://127.0.0.1:8545'

export function addressEnv(variable: string, fallback?: Address): Address {
  const value = process.env[variable] || fallback
  if (!value) throw new Error(`Set ${variable} to an Ethereum address`)
  const address = getAddress(value)
  if (address === zeroAddress) throw new Error(`${variable} must be nonzero`)
  return address
}

export function keyEnv(variable: string): PrivateKeyAccount | undefined {
  const value = process.env[variable]
  if (!value) return
  if (value.length !== 66 || !isHex(value)) throw new Error(`Invalid ${variable}`)
  try {
    return privateKeyToAccount(value)
  } catch {
    throw new Error(`Invalid ${variable}`)
  }
}

export async function connect(mode: 'fork' | 'sepolia') {
  const rpcUrl = process.env.RPC_URL || (mode === 'fork' ? localRpc : '')
  if (!rpcUrl) throw new Error('Set RPC_URL')
  const url = new URL(rpcUrl)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('RPC_URL must use HTTP(S)')
  if (mode === 'fork' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Fork mode requires a loopback Anvil RPC_URL')
  }
  const transport = http(rpcUrl, { retryCount: 1 })
  const client = createPublicClient({ chain: sepolia, transport, pollingInterval: 1500, ccipRead: false })
  const chainId = await client.getChainId()
  if (chainId !== sepolia.id) throw new Error(`Expected Sepolia chain ID, received ${chainId}`)

  let accounts: Address[] = []
  if (mode === 'fork') {
    type NodeInfo = { forkConfig?: { forkBlockNumber?: number }; hardFork: string }
    const nodeInfo = client.request as (args: { method: 'anvil_nodeInfo' }) => Promise<NodeInfo>
    const getAccounts = client.request as (args: { method: 'eth_accounts' }) => Promise<Address[]>
    const info = await nodeInfo({ method: 'anvil_nodeInfo' })
    if (!info.forkConfig?.forkBlockNumber) throw new Error('Anvil must be forked from Sepolia')
    accounts = (await getAccounts({ method: 'eth_accounts' })).map(address => getAddress(address))
    console.log(`Anvil Sepolia fork block=${info.forkConfig.forkBlockNumber} hardfork=${info.hardFork}`)
  }

  function wallet(account: Address | PrivateKeyAccount) {
    if (mode === 'fork' && (typeof account !== 'string' ||
      !accounts.some(address => isAddressEqual(address, account)))) {
      throw new Error('Fork signers must be unlocked Anvil accounts')
    }
    if (mode === 'sepolia' && typeof account === 'string') {
      throw new Error('Sepolia write operations require an environment-supplied key')
    }
    return createWalletClient({ chain: sepolia, transport, account })
  }

  async function mineAfter(timestamp: bigint) {
    if (mode !== 'fork') throw new Error('Only Anvil supports advancing time')
    const testRequest = client.request as (args:
      { method: 'evm_setNextBlockTimestamp'; params: [Hash] } |
      { method: 'evm_mine'; params: [] }
    ) => Promise<unknown>
    const { timestamp: current } = await client.getBlock()
    if (timestamp > current) {
      await testRequest({ method: 'evm_setNextBlockTimestamp', params: [toHex(timestamp)] })
      await testRequest({ method: 'evm_mine', params: [] })
    }
  }

  async function receipt(label: string, hash: Hash, expected = 'success') {
    return reportReceipt(label, await client.waitForTransactionReceipt({ hash }), expected)
  }

  return { client, wallet, receipt, accounts, mineAfter, mode }
}

export function reportReceipt(label: string, receipt: TransactionReceipt, expected = 'success') {
  console.log(`${label} gas=${receipt.gasUsed} block=${receipt.blockNumber} status=${receipt.status} tx=${receipt.transactionHash}`)
  if (receipt.status !== expected) throw new Error(`${label} returned ${receipt.status}, expected ${expected}`)
  return receipt
}

export async function run(main: () => Promise<void>) {
  try {
    await main()
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error)
    for (const [key, value] of Object.entries(process.env)) {
      if (value && (key.endsWith('_PRIVATE_KEY') || key === 'RPC_URL' || key === 'ENS_COMMIT_SECRET')) {
        message = message.replaceAll(value, '[redacted]')
        if (value.length === 66 && value.startsWith('0x')) {
          message = message.replaceAll(value.slice(2), '[redacted]')
        }
      }
    }
    console.error(message)
    process.exitCode = 1
  }
}
