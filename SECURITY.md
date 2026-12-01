# Security policy

Castro runs on your Mac as you, with your permissions, and so does the agent it runs.
Like pi, which Castro is built on, the agent has no sandbox: it reads and writes files and runs commands as you do, and it treats your home folder, your configuration and the repositories you work in as trusted.
Keep it in trusted repositories, or contain it in a virtual machine or container of your own.

## Supported versions

Only the newest release gets security fixes; `castro update` installs it.

## Reporting a vulnerability

Report a vulnerability privately through [GitHub's private vulnerability reporting](https://github.com/todor-jovanovski/castro/security/advisories/new), never in a public issue.
Include what an attacker gains, the steps or a proof of concept, the version (`castro --version`) and anything that limits it.
Castro is a one-person project, so reports are handled as time allows; a confirmed vulnerability gets a fix and an advisory, with credit if you want it.

## In scope

- How Castro installs and updates itself: `install.sh`, `castro update` and its check of each release's build provenance, and the Node, Neovim, plugins and tools it downloads and checks against their pins.
- The release and upgrade workflows in this repository, and what they publish.
- Castro's own code: the `castro` command, its extensions inside pi, its Neovim configuration, its herdr plugin, and the sockets its editor servers listen on.

## Out of scope

- Anything that needs prior write access to your home folder, your configuration, your environment or a repository you work in, unless Castro grants that access itself.
- Prompt injection and malicious model output: the agent follows instructions it reads, as pi's does.
- Working in untrusted repositories, and installing untrusted pi packages, skills, extensions, MCP servers or language servers.
- Vulnerabilities in pi, herdr, Neovim, Node or the tools Castro configures, which belong to their own projects; tell us if Castro pins an affected version.
