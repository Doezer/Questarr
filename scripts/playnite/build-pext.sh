#!/usr/bin/env bash
# Package extensions/playnite-questarr as a Playnite .pext (a zip with extension.yaml at its root).
# Usage: scripts/playnite/build-pext.sh <version X.Y.Z> <output-dir>
set -euo pipefail

version="${1:?version (X.Y.Z) required}"
out_dir="${2:?output directory required}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid version: $version" >&2; exit 1; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
src="$root/extensions/playnite-questarr"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

# Runtime files only: the docs screenshots, the tests and the add-on manifest are not shipped.
cp "$src/Questarr.psm1" "$src/extension.yaml" "$src/README.md" "$stage/"
sed -i -E "s/^Version:.*/Version: ${version}/" "$stage/extension.yaml"
grep -q "^Version: ${version}\$" "$stage/extension.yaml"

mkdir -p "$out_dir"
out="$(cd "$out_dir" && pwd)/Questarr_Integration_${version//./_}.pext"
rm -f "$out"
(cd "$stage" && zip -q -X "$out" extension.yaml Questarr.psm1 README.md)
echo "$out"
