import json
import sys
from pathlib import Path

from .init import write_scaffold


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[0] != "init":
        sys.stderr.write("usage: python -m functorial_kit init <dir> [--package <name>] [--kit <dependency-spec>]\n")
        return 2
    directory = Path(argv[1]).resolve()
    package = argv[argv.index("--package") + 1] if "--package" in argv else "project"
    kit_spec = argv[argv.index("--kit") + 1] if "--kit" in argv else "functorial-kit"
    written = write_scaffold(directory, package, kit_spec)
    sys.stdout.write(json.dumps({"command": "init", "dir": str(directory), "written": written}, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
