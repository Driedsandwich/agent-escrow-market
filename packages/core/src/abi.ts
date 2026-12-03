export const erc8183Abi = [
  {
    type: "event", name: "JobCreated", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "client", type: "address", indexed: true },
      { name: "provider", type: "address", indexed: true },
      { name: "evaluator", type: "address", indexed: false },
      { name: "expiredAt", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "ProviderSet", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "provider", type: "address", indexed: true },
    ],
  },
  {
    type: "event", name: "BudgetSet", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "JobFunded", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "client", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "JobSubmitted", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "provider", type: "address", indexed: true },
      { name: "deliverable", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event", name: "JobCompleted", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "evaluator", type: "address", indexed: true },
      { name: "reason", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event", name: "JobRejected", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "rejector", type: "address", indexed: true },
      { name: "reason", type: "bytes32", indexed: false },
    ],
  },
  {
    type: "event", name: "JobExpired", anonymous: false,
    inputs: [{ name: "jobId", type: "uint256", indexed: true }],
  },
  {
    type: "event", name: "PaymentReleased", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "provider", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "Refunded", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "client", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "function", name: "paymentToken", stateMutability: "view", inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function", name: "createJob", stateMutability: "nonpayable",
    inputs: [
      { name: "provider", type: "address" },
      { name: "evaluator", type: "address" },
      { name: "expiredAt", type: "uint256" },
      { name: "description", type: "string" },
      { name: "hook", type: "address" },
    ],
    outputs: [{ name: "jobId", type: "uint256" }],
  },
  {
    type: "function", name: "setProvider", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "provider", type: "address" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "setBudget", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "amount", type: "uint256" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "fund", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "expectedBudget", type: "uint256" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "submit", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "deliverable", type: "bytes32" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "complete", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "reason", type: "bytes32" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "reject", stateMutability: "nonpayable",
    inputs: [
      { name: "jobId", type: "uint256" },
      { name: "reason", type: "bytes32" },
      { name: "optParams", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "claimRefund", stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function", name: "getJob", stateMutability: "view",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [{
      name: "", type: "tuple", internalType: "struct IERC8183.Job",
      components: [
        { name: "client", type: "address" },
        { name: "provider", type: "address" },
        { name: "evaluator", type: "address" },
        { name: "hook", type: "address" },
        { name: "budget", type: "uint256" },
        { name: "expiredAt", type: "uint256" },
        { name: "status", type: "uint8", internalType: "enum IERC8183.Status" },
        { name: "description", type: "string" },
      ],
    }],
  },
  { type: "function", name: "jobCount", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "uint256" }] },
] as const;

export const payOnPassHookAbi = [
  {
    type: "event", name: "TaskPosted", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "client", type: "address", indexed: true },
      { name: "maxBudget", type: "uint256", indexed: false },
      { name: "bidDeadline", type: "uint64", indexed: false },
      { name: "revealWindow", type: "uint64", indexed: false },
      { name: "hiddenCommit", type: "bytes32", indexed: false },
      { name: "packageHash", type: "bytes32", indexed: false },
      { name: "taskPackage", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event", name: "BidPlaced", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "bidder", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "BidWon", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "provider", type: "address", indexed: true },
      { name: "amount", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "DeliveryPublished", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "provider", type: "address", indexed: true },
      { name: "deliverable", type: "bytes32", indexed: false },
      { name: "delivery", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event", name: "HiddenTestsRevealed", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "hiddenTestsHash", type: "bytes32", indexed: false },
      { name: "salt", type: "bytes32", indexed: false },
      { name: "hiddenTests", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event", name: "ReportPublished", anonymous: false,
    inputs: [
      { name: "jobId", type: "uint256", indexed: true },
      { name: "evaluator", type: "address", indexed: true },
      { name: "completed", type: "bool", indexed: false },
      { name: "reason", type: "bytes32", indexed: false },
      { name: "report", type: "bytes", indexed: false },
    ],
  },
  {
    type: "function", name: "beforeAction", stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "uint256" }, { name: "selector", type: "bytes4" }, { name: "data", type: "bytes" }],
    outputs: [],
  },
  {
    type: "function", name: "afterAction", stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "uint256" }, { name: "selector", type: "bytes4" }, { name: "data", type: "bytes" }],
    outputs: [],
  },
  {
    type: "function", name: "core", stateMutability: "view", inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function", name: "placeBid", stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "uint256" }, { name: "amount", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function", name: "revealHiddenTests", stateMutability: "nonpayable",
    inputs: [{ name: "jobId", type: "uint256" }, { name: "salt", type: "bytes32" }, { name: "hiddenTests", type: "bytes" }],
    outputs: [],
  },
  {
    type: "function", name: "getMarket", stateMutability: "view",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [{
      name: "", type: "tuple", internalType: "struct IPayOnPassHook.Market",
      components: [
        { name: "maxBudget", type: "uint256" },
        { name: "bestBid", type: "uint256" },
        { name: "bestBidder", type: "address" },
        { name: "bidDeadline", type: "uint64" },
        { name: "revealWindow", type: "uint64" },
        { name: "submittedAt", type: "uint64" },
        { name: "opened", type: "bool" },
        { name: "awarded", type: "bool" },
        { name: "revealed", type: "bool" },
        { name: "hiddenCommit", type: "bytes32" },
        { name: "packageHash", type: "bytes32" },
        { name: "hiddenTestsHash", type: "bytes32" },
      ],
    }],
  },
  {
    type: "function", name: "revealDeadline", stateMutability: "view",
    inputs: [{ name: "jobId", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

export const openParamsAbi = [{
  name: "params", type: "tuple", internalType: "struct IPayOnPassHook.OpenParams",
  components: [
    { name: "bidDeadline", type: "uint64" },
    { name: "revealWindow", type: "uint64" },
    { name: "hiddenCommit", type: "bytes32" },
    { name: "taskPackage", type: "bytes" },
  ],
}] as const;

export const erc20Abi = [
  {
    type: "event", name: "Transfer", anonymous: false,
    inputs: [
      { name: "from", type: "address", indexed: true },
      { name: "to", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event", name: "Approval", anonymous: false,
    inputs: [
      { name: "owner", type: "address", indexed: true },
      { name: "spender", type: "address", indexed: true },
      { name: "value", type: "uint256", indexed: false },
    ],
  },
  {
    type: "function", name: "totalSupply", stateMutability: "view", inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "balanceOf", stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "allowance", stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function", name: "transfer", stateMutability: "nonpayable",
    inputs: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function", name: "approve", stateMutability: "nonpayable",
    inputs: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function", name: "transferFrom", stateMutability: "nonpayable",
    inputs: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;
