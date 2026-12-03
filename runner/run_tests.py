import argparse
import ast
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

MAX_RESULT_BYTES = 256 * 1024


def static_test_count(path):
    module = ast.parse(path.read_bytes(), filename=path.name)
    function_nodes = (ast.FunctionDef, ast.AsyncFunctionDef)

    def is_test(node):
        return isinstance(node, function_nodes) and node.name.startswith("test")

    return sum(is_test(node) for node in module.body) + sum(
        is_test(method)
        for node in module.body
        if isinstance(node, ast.ClassDef) and node.name.startswith("Test")
        for method in node.body
    )


class TestResults:
    def __init__(self):
        self.outcomes = {}
        self.collected = 0

    def pytest_collection_finish(self, session):
        self.collected = len(session.items)

    def pytest_collectreport(self, report):
        if report.failed or report.skipped:
            self.outcomes[report.nodeid] = "errors"

    def pytest_runtest_logreport(self, report):
        if report.when != "call":
            if report.failed or report.skipped:
                self.outcomes[report.nodeid] = "errors"
        else:
            outcome = "passed" if report.passed and not hasattr(report, "wasxfail") else "failed"
            self.outcomes.setdefault(report.nodeid, outcome)

    def summary(self):
        return {
            "collected": self.collected,
            "passed": sum(value == "passed" for value in self.outcomes.values()),
            "failed": sum(value == "failed" for value in self.outcomes.values()),
            "errors": sum(value == "errors" for value in self.outcomes.values()),
            "total": len(self.outcomes),
            "failed_node_ids": sorted(
                node for node, outcome in self.outcomes.items() if outcome != "passed"
            ),
        }


def pytest_child(test_file, solution_dir, result_path):
    import pytest

    sys.path.insert(0, str(solution_dir))
    results = TestResults()
    code = pytest.main(
        ["-c", "/dev/null", "--rootdir", str(test_file.parent),
         "--noconftest", "-p", "no:cacheprovider", str(test_file)],
        plugins=[results],
    )
    result_path.write_text(json.dumps(results.summary()), encoding="utf-8")
    return int(code)


def read_child_result(path):
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    with os.fdopen(os.open(path, flags), "rb") as result:
        info = os.fstat(result.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_RESULT_BYTES:
            raise ValueError("invalid pytest result file")
        data = json.loads(result.read(MAX_RESULT_BYTES + 1))
    fields = ("passed", "failed", "errors", "total", "collected")
    if not isinstance(data, dict) or any(type(data.get(field)) is not int or data[field] < 0 for field in fields):
        raise ValueError("invalid pytest counts")
    nodes = data.get("failed_node_ids")
    if not isinstance(nodes, list) or any(not isinstance(node, str) for node in nodes):
        raise ValueError("invalid pytest node IDs")
    if data["total"] != data["passed"] + data["failed"] + data["errors"]:
        raise ValueError("inconsistent pytest counts")
    return {**{field: data[field] for field in fields}, "failed_node_ids": nodes}


def run_file(test_file, solution_dir, result_path, timeout):
    command = [
        sys.executable, "-I", "-B", __file__, "--pytest-child",
        str(test_file), str(solution_dir), str(result_path),
    ]
    empty = {"passed": 0, "failed": 0, "errors": 0, "total": 0, "collected": 0, "failed_node_ids": []}
    with subprocess.Popen(
        command, cwd=test_file.parent, start_new_session=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={"HOME": "/tmp", "TMPDIR": "/tmp", "PATH": os.defpath, "PYTEST_DISABLE_PLUGIN_AUTOLOAD": "1"},
    ) as process:
        try:
            return_code = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            return empty, "pytest timed out"
        finally:
            # Stop descendants that stayed in pytest's process group.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
    try:
        result = read_child_result(result_path)
    except (OSError, ValueError):
        return empty, "pytest exited without a valid result"
    if return_code != 0:
        return result, "pytest failed"
    return result, None


def fingerprint(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("test is no longer a regular file")
    with path.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    return (info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns,
            digest)


def fingerprints(test_dir):
    return {path.name: fingerprint(path) for path in test_dir.glob("*.py")}


def run_tests(solution_path, test_dir, timeout):
    # Pytest runs as our UID. Protect the supervisor's descriptors in /proc.
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE
        raise RuntimeError("could not protect supervisor process")

    sources = sorted(test_dir.glob("*.py"))
    static = {}
    for source in sources:
        try:
            static[source.name] = static_test_count(source)
        except (SyntaxError, ValueError):
            static[source.name] = None

    results = {}
    problem = None
    for name, expected in static.items():
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary)
            solution_dir = work / "solution"
            solution_dir.mkdir()
            shutil.copyfile(solution_path, solution_dir / solution_path.name)
            tests = work / "tests"
            tests.mkdir()
            for source in sources:
                target = tests / source.name
                shutil.copyfile(source, target)
                target.chmod(0o444)

            baseline = fingerprints(tests)
            result, issue = run_file(tests / name, solution_dir, work / "result.json", timeout)
            results[name] = {**result, "static_total": expected, "problem": issue}
            try:
                intact = fingerprints(tests) == baseline
            except (OSError, ValueError):
                intact = False
            if not intact:
                problem = "Copied test files changed during evaluation"
                break
    return {"files": results, "problem": problem}


def main():
    if len(sys.argv) == 5 and sys.argv[1] == "--pytest-child":
        return pytest_child(*(Path(argument) for argument in sys.argv[2:]))

    parser = argparse.ArgumentParser()
    parser.add_argument("--entrypoint", required=True)
    parser.add_argument("--timeout", type=float, required=True)
    args = parser.parse_args()
    if Path(args.entrypoint).name != args.entrypoint or not args.entrypoint.endswith(".py"):
        parser.error("entrypoint must be a Python filename")

    output = run_tests(Path("/in/solution") / args.entrypoint, Path("/in/tests"), args.timeout)
    print(json.dumps(output, separators=(",", ":")), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
