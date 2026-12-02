// install.sh, which each release carries, for a Mac without Castro: curl -fsSL <release>/install.sh | sh. Everything it
// downloads is checked against the SHA-256 hashes written into it when the release was made: Castro's package, and the
// Node Castro runs on (ADR-0016), which it hands to Castro's own installer so that one is not downloaded twice.
import type { RuntimePin } from "../src/setup/runtimes.ts";

export interface InstallScriptValues {
	version: string;
	/** The release's page, for people reading the script. */
	releaseUrl: string;
	/** Where the package is, an https: URL, or a file: one in tests. */
	packageUrl: string;
	packageSha256: string;
	node: RuntimePin;
}

/** Single-quoted for sh; every value here is a URL, a version or a hash, but none is trusted to be. */
function quoted(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function installScript({ version, releaseUrl, packageUrl, packageSha256, node }: InstallScriptValues): string {
	return `#!/bin/sh
# Installs Castro ${version} on this Mac: ${releaseUrl}
# It downloads Castro's package and the Node Castro runs on, checks each against the SHA-256 written below when the
# release was made, and installs Castro as castro update --from does: into ~/.castro/install, with castro linked into
# ~/.local/bin. Running it again repairs an install; castro update moves to newer releases.
set -eu

castro_version=${quoted(version)}
castro_package_url=${quoted(packageUrl)}
castro_package_sha256=${quoted(packageSha256)}
node_version=${quoted(node.version)}
node_arm64_file=${quoted(node.downloads["darwin-arm64"].file)}
node_arm64_sha256=${quoted(node.downloads["darwin-arm64"].sha256)}
node_x64_file=${quoted(node.downloads["darwin-x64"].file)}
node_x64_sha256=${quoted(node.downloads["darwin-x64"].sha256)}

fail() {
  printf 'Installing Castro failed: %s\\n' "$*" >&2
  exit 1
}

# Downloads a URL to a file and checks it against a SHA-256.
download() {
  curl --fail --silent --show-error --location --retry 3 --proto '=https,file' --proto-redir '=https' \\
    --output "$2" "$1" || fail "Could not download $1."
  actual=$(/usr/bin/shasum -a 256 "$2" | cut -d ' ' -f 1)
  [ "$actual" = "$3" ] || fail "$1 has the SHA-256 $actual, not $3, which this script expects."
}

# Everything runs from this function, called on the last line, so a download cut short runs nothing.
install_castro() {
  [ "$(uname -s)" = Darwin ] || fail "Castro runs on macOS only."
  # Apple silicon gets the native Node, even when this shell runs under Rosetta.
  if [ "$(uname -m)" = arm64 ] || [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
    node_file=$node_arm64_file
    node_sha256=$node_arm64_sha256
  else
    node_file=$node_x64_file
    node_sha256=$node_x64_sha256
  fi
  # git installs Castro's Neovim plugins, and a C compiler builds their Tree-sitter parsers.
  /usr/bin/xcode-select -p >/dev/null 2>&1 ||
    fail "Castro needs Xcode's Command Line Tools; run xcode-select --install, then this script again."

  tmp=$(mktemp -d "\${TMPDIR:-/tmp}/castro-install.XXXXXX") || fail "Could not make a temporary folder."
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 130' INT TERM

  printf 'Downloading Castro %s\\n' "$castro_version"
  download "$castro_package_url" "$tmp/castro.tar.gz" "$castro_package_sha256"
  mkdir "$tmp/package"
  /usr/bin/tar -xzf "$tmp/castro.tar.gz" -C "$tmp/package" || fail "Could not extract Castro's package."

  node_mirror=\${CASTRO_NODE_MIRROR:-https://nodejs.org/dist}
  node_mirror=\${node_mirror%/}
  printf 'Downloading Node %s\\n' "$node_version"
  mkdir -p "$tmp/node-mirror/v$node_version"
  download "$node_mirror/v$node_version/$node_file" "$tmp/node-mirror/v$node_version/$node_file" "$node_sha256"
  /usr/bin/tar -xf "$tmp/node-mirror/v$node_version/$node_file" -C "$tmp" || fail "Could not extract Node."

  # Castro's installer takes its Node from the download just checked, which it checks again, rather than download it
  # twice.
  CASTRO_NODE_MIRROR=$(printf 'file://%s/node-mirror' "$tmp" | sed 's/ /%20/g')
  export CASTRO_NODE_MIRROR
  "$tmp/\${node_file%.tar.xz}/bin/node" "$tmp/package/castro/bin/castro.js" update --self --from "$tmp/package/castro" ||
    fail "Castro's installer stopped; what it printed above says why."
  printf 'Castro %s is installed. Run castro in a terminal, best inside herdr: https://herdr.dev\\n' "$castro_version"
}

install_castro
`;
}
