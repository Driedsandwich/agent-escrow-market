#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
die() { echo "Demo: $*" >&2; exit 1; }
for tool in anvil forge node pnpm python3 docker; do
  command -v "$tool" >/dev/null || die "Missing required command: $tool"
done
docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || die "Docker daemon is unavailable."
[[ -f contracts/lib/forge-std/src/Script.sol && -f contracts/lib/openzeppelin-contracts/contracts/token/ERC20/ERC20.sol ]] ||
  die "Foundry libraries are missing. See packages/agents/README.md for setup."

export AEM_RUNNER_IMAGE=${AEM_RUNNER_IMAGE:-aem-runner:python3.12-pytest8.4.2}
docker build --tag "$AEM_RUNNER_IMAGE" runner
pnpm -r build

log_dir=${AEM_DEMO_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/aem-demo.XXXXXX")}
mkdir -p -- "$log_dir"
log_dir=$(cd -- "$log_dir" && pwd)
echo "Agent logs: $log_dir"
runtime_dir=$(mktemp -d "${TMPDIR:-/tmp}/aem-chain.XXXXXX")
pids=()
cleanup() {
  local pid
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  rm -rf -- "$runtime_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The banner stays in a pipe. Store each development key in a distinct shell variable.
unset AEM_RPC_URL AEM_AGENT_PRIVATE_KEY EVALUATOR_PRIVATE_KEY requester_key worker_a_key worker_b_key evaluator_key
declare -a dev_addresses=()
coproc CHAIN { exec anvil --host 127.0.0.1 --port "${AEM_DEMO_PORT:-0}" --chain-id 31337 --hardfork cancun --block-time 1 --accounts 4 2>&1; }
pids+=("$CHAIN_PID")
exec 3<&"${CHAIN[0]}"
while IFS= read -r -t 10 -u 3 line; do
  if [[ "$line" =~ ^\(([0-3])\)[[:space:]]+(0x[[:xdigit:]]{40})[[:space:]] ]]; then
    dev_addresses[${BASH_REMATCH[1]}]=${BASH_REMATCH[2]}
  elif [[ "$line" =~ ^\(([0-3])\)[[:space:]]+(0x[[:xdigit:]]{64})$ ]]; then
    case "${BASH_REMATCH[1]}" in
      0) requester_key=${BASH_REMATCH[2]} ;;
      1) worker_a_key=${BASH_REMATCH[2]} ;;
      2) worker_b_key=${BASH_REMATCH[2]} ;;
      3) evaluator_key=${BASH_REMATCH[2]} ;;
    esac
  elif [[ "$line" =~ ^Listening[[:space:]]on[[:space:]](127\.0\.0\.1:[0-9]+)$ ]]; then
    export AEM_RPC_URL="http://${BASH_REMATCH[1]}"
    break
  fi
done
unset line
[[ ${#dev_addresses[@]} -eq 4 && -n ${requester_key:-} && -n ${worker_a_key:-} &&
   -n ${worker_b_key:-} && -n ${evaluator_key:-} && -n ${AEM_RPC_URL:-} ]] || die "Could not read Anvil's dev accounts and RPC address."
cat <&3 >/dev/null &
pids+=("$!")
exec 3<&-

export AEM_CHAIN_ID=31337 AEM_FROM_BLOCK=0 AEM_POLL_MS=350
export AEM_TOKEN_DECIMALS=6 AEM_TOKEN_SYMBOL=tUSD
export AEM_EVALUATOR_ADDRESS=${dev_addresses[3]}
compiler=${AEM_SOLC_PATH:-0.8.28}
deployment=$(cd contracts && FOUNDRY_BROADCAST="$runtime_dir/broadcast" FOUNDRY_CACHE_PATH="$runtime_dir/cache" \
  FOUNDRY_OUT="$runtime_dir/out" forge script script/DeployLocal.s.sol:DeployLocal --use "$compiler" \
  --rpc-url "$AEM_RPC_URL" --unlocked --sender "${dev_addresses[0]}" --broadcast)
export AEM_CORE_ADDRESS=$(awk '$1 == "AgenticCommerce" {print $2}' <<<"$deployment")
export AEM_HOOK_ADDRESS=$(awk '$1 == "PayOnPassHook" {print $2}' <<<"$deployment")
[[ "$AEM_CORE_ADDRESS" =~ ^0x[[:xdigit:]]{40}$ && "$AEM_HOOK_ADDRESS" =~ ^0x[[:xdigit:]]{40}$ ]] ||
  die "Could not read contract addresses from DeployLocal."
echo "Deployed TestUSD, AgenticCommerce, and PayOnPassHook."
node packages/agents/dist/demo.js mint "${dev_addresses[0]}"

EVALUATOR_PRIVATE_KEY="$evaluator_key" node packages/evaluator/dist/service.js &
pids+=("$!")
export AEM_FIXTURE_SOLVER="$root/scripts/fixture-solver.sh"
export AEM_SOLVER_CMD=${AEM_SOLVER_CMD:-'exec "$AEM_FIXTURE_SOLVER"'}

stop_workers() {
  local pid
  for pid in "$@"; do kill "$pid" 2>/dev/null || true; done
  for pid in "$@"; do wait "$pid" 2>/dev/null || true; done
}

run_round() {
  local example=$1 title=$2 budget=$3 price=$4
  local workers=() requester_pid deadline
  AEM_AGENT_PRIVATE_KEY="$worker_a_key" AEM_AGENT_NAME=worker-a AEM_LOG_FILE="$log_dir/worker-a.jsonl" \
    AEM_SOLVER_MODE=command AEM_JOB_TITLE="$title" AEM_WAIT_FOR_BID=0 AEM_BID_STRATEGY=fixed AEM_BID_AMOUNT="$price" \
    node packages/agents/dist/main.js worker &
  workers+=("$!")
  if [[ "$example" == normalize-date ]]; then
    AEM_AGENT_PRIVATE_KEY="$worker_b_key" AEM_AGENT_NAME=worker-b AEM_LOG_FILE="$log_dir/worker-b.jsonl" \
      AEM_SOLVER_MODE=shortcut AEM_JOB_TITLE="$title" AEM_WAIT_FOR_BID=1 AEM_BID_STRATEGY=fixed AEM_BID_AMOUNT=35000000 \
      node packages/agents/dist/main.js worker &
    workers+=("$!")
  fi
  pids+=("${workers[@]}")

  AEM_AGENT_PRIVATE_KEY="$requester_key" AEM_AGENT_NAME=requester AEM_LOG_FILE="$log_dir/requester.jsonl" \
    AEM_TASK_PATH="$root/examples/$example/task.json" AEM_HIDDEN_TESTS_PATH="$root/examples/$example/hidden.json" \
    AEM_MAX_BUDGET="$budget" AEM_BID_SECONDS=18 AEM_DELIVERY_SECONDS=60 AEM_REVEAL_SECONDS=25 \
    node packages/agents/dist/main.js requester &
  requester_pid=$!
  pids+=("$requester_pid")
  deadline=$((SECONDS + 125))
  while kill -0 "$requester_pid" 2>/dev/null; do
    (( SECONDS < deadline )) || die "Timed out waiting for $title."
    sleep 1
  done
  wait "$requester_pid" || die "Requester failed for $title."
  stop_workers "${workers[@]}"
}

run_round normalize-date "Normalize dates" 50000000 42000000
run_round parse-durations "Parse durations" 30000000 28000000
node packages/agents/dist/demo.js verify "${dev_addresses[@]:0:3}"

# Optional: capture this run as the board's static replay (AEM_DEMO_SNAPSHOT=/absolute/path/snapshot.json).
if [[ -n ${AEM_DEMO_SNAPSHOT:-} ]]; then
  cat >"$log_dir/live-config.json" <<JSON
{"mode":"live","rpcUrl":"$AEM_RPC_URL","chainId":31337,"coreAddress":"$AEM_CORE_ADDRESS","hookAddress":"$AEM_HOOK_ADDRESS","fromBlock":"0","logBlockSpan":"2000","snapshot":"./snapshot.json"}
JSON
  pnpm --filter @aem/board snapshot "$log_dir/live-config.json" "$AEM_DEMO_SNAPSHOT"
fi
