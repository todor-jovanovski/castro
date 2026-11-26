# Experiment 3: Roslyn through the editor server

Throwaway code for Phase 0, experiment 3; the findings are in [docs/SPEC.md](../../docs/SPEC.md#findings).

- `start-editor.sh`: starts a headless editor server for one solution, with Neovim's and Roslyn's files under `/tmp/castro-exp03`.
- `editor/init.lua`: the editor server's configuration: roslyn.nvim pinned to the solution, and `castro.request`, which answers LSP requests with a notification.
- `src/editor-client.ts`: a small msgpack-RPC client for the editor server.
- `src/bench.ts`: measures load time, definitions, usages, responsiveness and memory, and prints only numbers, so no code from the solution leaves the machine.
- `src/pi-editor-tools.ts`: loaded with `castro -e`; the agent tools `editor_definition` and `editor_usages`, and a scripted faux model that calls them.

## Run it

It needs [experiment 4](../04-castro-entry/) installed, a restored solution, roslyn.nvim cloned to `/tmp/castro-exp03/roslyn.nvim`, and the language server:

```sh
dotnet tool install --tool-path /tmp/castro-exp03/tools roslyn-language-server --prerelease \
  --source https://pkgs.dev.azure.com/azure-public/vside/_packaging/vs-impl/nuget/v3/index.json
npm install
./start-editor.sh /absolute/path/to/Solution.sln
node src/bench.ts /tmp/castro-exp03/editor.sock /absolute/path/to/Solution.sln
CASTRO_HOME=/tmp/castro-exp03/castro-home ../04-castro-entry/bin/castro -e "$PWD/src/pi-editor-tools.ts" --model faux-script/editor --no-session -p go
```

The last command uses the symbol the benchmark found with the most usages.
Stop the editor server afterwards; Roslyn's daemon exits with its last client, because `start-editor.sh` sets its keep-alive to 0.
