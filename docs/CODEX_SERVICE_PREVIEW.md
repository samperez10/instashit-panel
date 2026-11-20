# Letting Codex hand out service preview addresses

On this VPS, the service-start and preview rules have been appended to the global `/data/home/.codex/AGENTS.md`, and the previous guidance is backed up. New Codex sessions read these rules; each project's own `AGENTS.md` can still add its framework and run instructions.

The global file is used because Codex resolves project guidance from the Git root toward the current directory; the parent `/data/home/projects/AGENTS.md` is not necessarily inherited by each independent repository below it. See the [OpenAI documentation](https://developers.openai.com/codex/guides/agents-md) for how rules are discovered and prioritized.

## Everyday use

Start a session in the project directory and simply say:

> Start this project so I can preview it. Pick a free port using this machine's port rules, verify the service, then give me the full code-server preview link.

The AI should check the port, start the service and return:

```text
https://your-code-server-entry/proxy/project-port/
```

For example, if the project listens on 3003, use `/proxy/3003/` under the editor entry. Previews require signing in to code-server, and several projects share the same public editor entry. 8080 is reserved for code-server and 47831 for Codex Relay Manager.

code-server has automatic port discovery enabled, but the AI still has to start the application before the port can be reached. If the application's asset paths and HMR do not support a proxy prefix, adjust them for the framework and verify the result; when necessary, use `/absproxy/port/` together with the application's base path.

## When you need a separate public link

Tell the AI explicitly:

> Deploy this service as an independent public entry, configure it to keep running, check the existing port publications, and give me the address after verifying it.

The AI can use the already installed `instabox-port publish <port> --name <name> --json` and should trust the URL returned by the command. An independent public entry does not automatically inherit the editor's login protection; configure application authentication according to the project's needs. If the platform port quota is insufficient, do not cancel other services' publications without permission.

In an existing session, you can also ask directly: "First read `/data/home/.codex/AGENTS.md` and continue according to its service preview rules."
