import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import catalog from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' }
import {
  ALL_ERROR_ABI, BasicFactory, EngineBlox, GuardController, GuardConfigActionType,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as guardSelectors,
  GUARD_CONTROLLER_OPERATION_TYPES as guardOperations,
  MetaTransactionSigner, RoleConfigActionType, RuntimeRBAC,
  RUNTIME_RBAC_FUNCTION_SELECTORS as roleSelectors,
  RUNTIME_RBAC_OPERATION_TYPES as roleOperations,
  TxAction, assertInnerSuccess, assertNetworkIsOfficial, assertOwnedAccount,
  basicFactorySendGasLimit, decodeRevert, encodeAddFunctionToRole, encodeAddTargetToWhitelist,
  encodeRegisterFunction, getOfficialAddress, getOfficialBasicMint, guardConfigBatchExecutionParams,
  resolveOfficialNetwork, roleConfigBatchExecutionParams,
  type OfficialAddressesFile,
} from '@bloxchain/sdk'
import { basicAccountAbi } from '@bloxchain/sdk/abi'
import solc from 'solc'
import {
  encodeAbiParameters, erc20Abi, isAddressEqual, parseAbi, parseAbiParameters, toFunctionSelector,
  type Address, type Hash, type Hex, type TransactionReceipt,
} from 'viem'
import { ens } from '../ens/deployments.js'
import { addressEnv, connect, reportReceipt, run } from '../rpc.js'

const mintAbi = parseAbi(['function mint(address to, uint256 amount)'])
const marketAbi = parseAbi([
  'constructor(address paymentToken)',
  'function funded(address requester) view returns (uint256)',
  'function fundTask(uint256 amount)',
])
const approveSignature = 'approve(address,uint256)'
const marketSignature = 'fundTask(uint256)'
const transferSelector = toFunctionSelector('transfer(address,uint256)')
const timeLock = 86_400n

function compileMarket(): Hex {
  const file = 'MarketStandIn.sol'
  const content = readFileSync(new URL(file, import.meta.url), 'utf8')
  const output = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources: { [file]: { content } },
    settings: { evmVersion: 'cancun', outputSelection: { '*': { '*': ['evm.bytecode.object'] } } },
  }))) as {
    errors?: { severity: string; formattedMessage: string }[]
    contracts?: Record<string, { MarketStandIn: { evm: { bytecode: { object: string } } } }>
  }
  const errors = output.errors?.filter(entry => entry.severity === 'error') ?? []
  assert.equal(errors.length, 0, errors.map(entry => entry.formattedMessage).join('\n'))
  const bytecode = output.contracts?.[file]?.MarketStandIn.evm.bytecode.object
  assert.ok(bytecode, 'Missing market bytecode')
  return `0x${bytecode}`
}

await run(async () => {
  const { client, wallet, accounts, receipt } = await connect('fork')
  const owner = addressEnv('BLOX_OWNER_ADDRESS', accounts[0])
  const broadcaster = addressEnv('BLOX_BROADCASTER_ADDRESS', accounts[1])
  const recovery = addressEnv('BLOX_RECOVERY_ADDRESS', accounts[2])
  const recipient = addressEnv('BLOX_REFUSED_RECIPIENT', accounts[8])
  assert.equal(new Set([owner, broadcaster, recovery, recipient]).size, 4,
    'Use four distinct role and recipient addresses')
  const ownerWallet = wallet(owner)
  const relayWallet = wallet(broadcaster)

  const network = resolveOfficialNetwork(catalog as OfficialAddressesFile, await client.getChainId())
  assertNetworkIsOfficial(network)
  const { factory: factoryAddress, implementation } = getOfficialBasicMint(network)
  const guardDefinitions = getOfficialAddress(network, 'GuardControllerDefinitions')
  const roleDefinitions = getOfficialAddress(network, 'RuntimeRBACDefinitions')
  const factoryGas = basicFactorySendGasLimit(network)
  console.log(`factory=${factoryAddress} implementation=${implementation} mintGasLimit=${factoryGas}`)
  console.log(`owner=${owner} broadcaster=${broadcaster} recovery=${recovery} refusedRecipient=${recipient}`)
  const factory = new BasicFactory(client, ownerWallet, factoryAddress, ownerWallet.chain, factoryGas)
  const mint = await factory.cloneBlox(
    { initialOwner: owner, broadcaster, recovery, timeLockPeriodSec: timeLock }, { from: owner },
  )
  const mintReceipt = reportReceipt('BasicFactory self-owner mint', await mint.wait())
  const mintedAddress = factory.cloneAddressFromReceipt(mintReceipt)
  assert.ok(mintedAddress, 'Missing BloxCloned event')
  const account: Address = mintedAddress
  assert.ok(await factory.isClone(account), 'Factory did not recognize the clone')
  await assertOwnedAccount(client, account, owner)
  console.log(`BLOX_ACCOUNT_ADDRESS=${account}`)

  const guard = new GuardController(client, relayWallet, account, relayWallet.chain)
  const roles = new RuntimeRBAC(client, relayWallet, account, relayWallet.chain)
  const signer = new MetaTransactionSigner(client, ownerWallet, account, ownerWallet.chain)
  const [delay, recoveryOnChain, broadcasters] = await Promise.all([
    guard.getTimeLockPeriodSec(), guard.getRecovery(), guard.getBroadcasters(),
  ])
  assert.equal(delay, timeLock)
  assert.ok(isAddressEqual(recoveryOnChain, recovery))
  assert.deepEqual(broadcasters.map(address => address.toLowerCase()), [broadcaster.toLowerCase()])
  console.log(`Verified clone owner, broadcaster, recovery and timelock=${delay}s`)

  const token = ens.mockUsdc
  const startingFunds = 10_000_000n
  const budget = 3_000_000n
  const deployment = await receipt('Deploy market stand-in', await ownerWallet.deployContract({
    abi: marketAbi, bytecode: compileMarket(), args: [token],
  }))
  const market = deployment.contractAddress
  assert.ok(market)
  await receipt('Mint MockUSDC to BasicAccount', await ownerWallet.writeContract({
    address: token, abi: mintAbi, functionName: 'mint', args: [account, startingFunds],
  }))
  console.log(`market=${market} token=${token} startingFunds=${startingFunds} budget=${budget} (6 decimals)`)

  const signAction = TxAction.SIGN_META_REQUEST_AND_APPROVE
  const relayAction = TxAction.EXECUTE_META_REQUEST_AND_APPROVE
  const options = { from: broadcaster }
  async function signedCall(
    handler: Hex, target: Address, selector: Hex, operation: Hex, params: Hex, innerGas: bigint,
  ) {
    const meta = await guard.createMetaTxParams(account, handler, signAction, 3600n, 0n, owner)
    const unsigned = await guard.generateUnsignedMetaTransactionForNew(
      owner, target, 0n, innerGas, operation, selector, params, meta,
    )
    return signer.signMetaTransactionWithWallet(unsigned)
  }

  function verifyInner(label: string, result: TransactionReceipt) {
    const outcomes = assertInnerSuccess(result, { address: account, abi: ALL_ERROR_ABI })
    assert.equal(outcomes.length, 1, `${label} must have a single terminal outcome`)
    console.log(`${label} inner txId=${outcomes[0].txId} status=COMPLETED`)
  }

  const policies = [
    { signature: approveSignature, operation: 'TOKEN_APPROVE', target: token },
    { signature: marketSignature, operation: 'MARKET_FUND_TASK', target: market },
  ].map(policy => ({ ...policy, selector: toFunctionSelector(policy.signature) }))

  const guardActions = policies.flatMap(({ signature, operation, selector, target }) => [
    {
      actionType: GuardConfigActionType.REGISTER_FUNCTION,
      data: encodeRegisterFunction(client, guardDefinitions, signature, operation, [signAction, relayAction]),
    },
    {
      actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(client, guardDefinitions, selector, target),
    },
  ])
  const config = await signedCall(
    guardSelectors.GUARD_CONFIG_BATCH_META_SELECTOR, account, guardSelectors.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
    guardOperations.CONTROLLER_CONFIG_BATCH, guardConfigBatchExecutionParams(client, guardDefinitions, guardActions),
    2_000_000n,
  )
  const guardResult = await guard.guardConfigBatchRequestAndApprove(config, options)
  verifyInner('Guard configuration', reportReceipt('Guard configuration', await guardResult.wait()))

  const roleActions = policies.flatMap(({ selector }) => [
    { role: EngineBlox.OWNER_ROLE, action: signAction },
    { role: EngineBlox.BROADCASTER_ROLE, action: relayAction },
  ].map(({ role, action }) => ({
    actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(client, roleDefinitions, role, {
      functionSelector: selector, grantedActionsBitmap: EngineBlox.createBitmapFromActions([action]),
    }),
  })))
  const grants = await signedCall(
    roleSelectors.ROLE_CONFIG_BATCH_META_SELECTOR, account, roleSelectors.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleOperations.ROLE_CONFIG_BATCH, roleConfigBatchExecutionParams(client, roleDefinitions, roleActions), 2_000_000n,
  )
  const roleResult = await roles.roleConfigBatchRequestAndApprove(grants, options)
  verifyInner('Role configuration', reportReceipt('Role configuration', await roleResult.wait()))

  for (const { signature, selector, target } of policies) {
    const targets = await guard.getFunctionWhitelistTargets(selector, owner)
    assert.deepEqual(targets.map(address => address.toLowerCase()), [target.toLowerCase()])
    console.log(`Allowed ${signature} (${selector}) on ${target}`)
  }
  assert.deepEqual(await guard.getFunctionWhitelistTargets(transferSelector, owner), [])
  console.log(`transfer(address,uint256) (${transferSelector}) whitelist=[]`)

  function executeIntent(target: Address, selector: Hex, params: Hex) {
    return signedCall(
      guardSelectors.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, target, selector,
      guardOperations.CONTROLLER_OPERATION, params, 250_000n,
    )
  }

  const approve = await executeIntent(token, policies[0].selector,
    encodeAbiParameters(parseAbiParameters('address, uint256'), [market, budget]))
  const approveResult = await guard.requestAndApproveExecution(approve, options)
  verifyInner('Approve', reportReceipt('Approve MockUSDC to stand-in', await approveResult.wait()))
  const allowance = () => client.readContract({
    address: token, abi: erc20Abi, functionName: 'allowance', args: [account, market],
  })
  assert.equal(await allowance(), budget)
  console.log(`Allowance after approve=${budget}`)

  const fund = await executeIntent(market, policies[1].selector,
    encodeAbiParameters(parseAbiParameters('uint256'), [budget]))
  const fundResult = await guard.requestAndApproveExecution(fund, options)
  verifyInner('Fund task', reportReceipt('Call stand-in fundTask', await fundResult.wait()))
  const balanceOf = (address: Address) => client.readContract({
    address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address],
  })
  const funded = await client.readContract({ address: market, abi: marketAbi, functionName: 'funded', args: [account] })
  assert.equal(funded, budget)
  assert.equal(await balanceOf(market), budget)
  assert.equal(await balanceOf(account), startingFunds - budget)
  assert.equal(await allowance(), 0n)
  console.log(`Stand-in funded[${account}]=${funded}, allowance consumed`)

  const recipientBefore = await balanceOf(recipient)
  const refused = await executeIntent(token, transferSelector,
    encodeAbiParameters(parseAbiParameters('address, uint256'), [recipient, 1_000_000n]))
  // Supply gas explicitly so the denied call is mined and the receipt measures its gas.
  const deniedHash = await relayWallet.writeContract({
    address: account, abi: basicAccountAbi, functionName: 'requestAndApproveExecution',
    args: [refused], gas: 1_000_000n,
  })
  await receipt('Refused ERC-20 transfer', deniedHash, 'reverted')
  const trace = await (client.request as (args: {
    method: 'debug_traceTransaction'; params: [Hash, { tracer: 'callTracer' }]
  }) => Promise<{ output?: Hex }>)({
    method: 'debug_traceTransaction', params: [deniedHash, { tracer: 'callTracer' }],
  })
  const revert = trace.output && decodeRevert(trace.output, ALL_ERROR_ABI)
  assert.ok(revert && ['TargetNotWhitelisted', 'NoPermission'].includes(revert.errorName),
    `Unexpected refusal trace output ${trace.output}`)
  console.log(`Decoded revert ${revert.errorName}(${revert.argsList.join(', ')}) data=${revert.raw}`)
  assert.equal(await balanceOf(recipient), recipientBefore)
  assert.equal(await balanceOf(account), startingFunds - budget)
  assert.equal(await balanceOf(market), budget)
  console.log(`Final balances: requester=${await balanceOf(account)} stand-in=${await balanceOf(market)} recipient=${await balanceOf(recipient)}`)
  console.log('Owner EIP-712 signatures and read calls used 0 on-chain gas. No timelock advance was used.')
})
