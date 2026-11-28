# OpenAssistant

OpenAssistant is a local-first desktop assistant for chat and background tasks. It saves conversations and tasks in a local SQLite database and includes an offline demo that needs no API key.

## Download and install

Download `openassistant_0.1.0_amd64.deb` from [GitHub Releases](https://github.com/edwardmfho/OpenAssistant/releases). The installer targets 64-bit x86 Debian and Ubuntu systems with a graphical desktop.

Open the downloaded file in your package installer, or run this command from the directory containing the download.

```sh
sudo apt install ./openassistant_0.1.0_amd64.deb
```

Launch **OpenAssistant** from your applications menu. The installer bundles the Python runtime. For Windows, macOS, and other architectures, follow the [source setup](#run-from-source) and [distribution](#distribution) instructions.

## Try the app

1. Leave the chat and task model fields blank under **Settings → Agent & models** to use the offline demo.
2. Send `task: Draft a plan` in chat. Watch the task progress in the background task panel. You can send another message or cancel the task while it runs. The demo simulates about five seconds of work.
3. Send `a2ui demo` to try an interactive card inside chat.

Set `OPENASSISTANT_TASK_CONCURRENCY` before launching to configure the number of simultaneous background runs (default 3). Each task has its own run context and starts with fresh message history. The desktop app saves tasks and chat history in its local SQLite database.

Open **Settings → Agent & models** to set a Pydantic AI text model ID for chat, such as `openai:gpt-4.1-mini` or `ollama:llama3.2`. You can also set a different model for background tasks. Leaving both fields blank uses the deterministic offline demo. The app saves model choices locally and applies them to new requests. Configure credentials and local endpoints through the provider’s documented authentication and environment settings before launching Electron. Choose a tool-capable model for delegation and background work. The background tool simulates work. See the [Pydantic AI model and provider guide](https://pydantic.dev/docs/ai/models/overview/).

## Run from source

Install Node.js 22.17+ or 24+ and a current version of uv. On Linux, Electron also needs a graphical session and its usual Chromium system libraries, including GTK, NSS, and ALSA.

```sh
git clone https://github.com/edwardmfho/OpenAssistant.git
cd OpenAssistant
npm ci
uv sync --project backend --locked
npm start
```

Vite serves the renderer on loopback with React hot reload. Restart `npm start` after changing main, preload, or Python code. The development backend uses `backend/.venv` directly. Both development and production keep the Python process working in Electron's per-user application data directory.

## Google Workspace

1. In Google Cloud, enable the Gmail, Drive, Docs, Sheets, and Slides APIs. Configure the OAuth consent screen and add your Google account as a test user if your app is in external testing. [Google Workspace OAuth setup](https://developers.google.com/workspace/guides/configure-oauth-consent)
2. Create an OAuth client of type **Desktop app** and download its JSON. Set `OPENASSISTANT_GOOGLE_OAUTH_CLIENT` to the absolute path of that file when running `npm start` or packaging with `npm run package` or `npm run make`. A packaged build includes the desktop client configuration so users can connect without a JSON file. In **Settings → Tools & integrations → Google Workspace**, choose **Connect Google Workspace** and complete consent in your browser. Builds without a configured client prompt for the JSON file. [Desktop app credentials](https://developers.google.com/workspace/guides/create-credentials#desktop-app)
3. Select a tool-capable chat model. Ask chat to search or read Gmail, save a draft, or create a Doc, Sheet, or Slides presentation. Short plain-text emails require you to review the message and type `SEND` in chat. You can review and send longer drafts in Gmail.

The app requests `gmail.readonly`, `gmail.compose`, and `drive.file`. Drive access covers files available to the app, including files it creates. OAuth tokens are stored in the app's local data directory. Retrieved email can be passed to your selected model and retained in local conversation history. Disconnect under **Tools & integrations** to remove local credentials and revoke the grant. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

## Web search

The packaged app includes SearXNG. With a tool-capable model selected, ask chat to search the web or assign a background task that needs web research. Both agents can use the `web_search` tool and cite source links. Search runs on demand on your device and sends queries to the configured upstream search engines. The offline demo stays offline. [SearXNG search API](https://docs.searxng.org/dev/search_api.html)

For development, run `npm run bundle:python` to stage the same SearXNG runtime before testing search with `npm start`. The package includes the pinned upstream source archive and license in `resources/python-backend/searxng`.

## Browser tasks

Ask chat or a background task to read a public page or find a phrase on it with `fetch_url`.
For interactive work, ask the agent to navigate, click a control, or fill a form with `browser_control`.
Regular browser tasks use a fresh headless session and public HTTPS pages.

To use a saved password, open **Settings → Privacy & data → Saved website passwords** and save the HTTPS origin and password. The desktop app encrypts the password with Electron `safeStorage` and stores the ciphertext in local SQLite. On Linux, the vault requires a supported OS keyring.

In chat, ask OpenAssistant to open the sign-in page and use its saved password. The desktop prompt shows the exact origin and asks you to approve or reject one fill. OpenAssistant fills a visible password input in the top-level page. Finish signing in directly in the Chrome window, which stays open for up to five minutes.

Browser automation uses the installed stable Google Chrome through Playwright. Install Google Chrome on the host to enable interactive browser tasks.

## Testing

```sh
npm run typecheck
npm test
npm run test:python
npm run build
```

Vitest exercises concurrent AG-UI runs through the Python supervisor and verifies the A2UI catalog, state updates, and action routing. Pytest covers RPC validation, task scheduling, cancellation, progress, and an offline chat-to-task round trip over stdio. The production Vite build writes to `dist/`.

## Distribution

Run the following on a native Windows, macOS, or glibc Linux runner for each OS and CPU architecture you ship.

```sh
npm run package
npm run make
```

Forge builds the Electron bundles, stages Python, and produces an unpacked app under `out/`. Forge writes ZIP archives for Windows and macOS under `out/make/`. Extract the entire archive before running the app. On Linux, Forge creates a Debian package. See the [Debian packaging guide](BUILD-DEB.md). The build runner downloads dependencies. End users launch the app without installing Node.js, Python, or uv.

`npm run bundle:python` runs the staging step independently. uv retrieves Astral's managed CPython using the patch version in `backend/.python-version`. The script copies the relocatable interpreter, installs the locked production wheels into a temporary environment, stages the installed packages alongside the service, and runs a greeting smoke test. Forge puts this bundle outside `app.asar` in Electron's resources directory. Keep the entire bundle together, including its licenses and native libraries. [Astral managed CPython documentation](https://docs.astral.sh/uv/concepts/python-versions/#managed-python-distributions)

For public releases, configure signing and test the extracted artifact on each target. On macOS, set `OPENASSISTANT_MAC_SIGN=1` and provide a Developer ID identity to enable signing, then notarize using your release credentials. Windows signing and macOS notarization depend on the publisher's credentials. [Electron Forge code signing](https://www.electronforge.io/guides/code-signing)

## Project layout

| Path | Responsibility |
| --- | --- |
| `src/main` | Window and local asset protocol, IPC sender validation, Python supervision |
| `src/preload` | Sandboxed context bridge for chat and task operations |
| `src/renderer` | React UI, Tailwind theme, and editable shadcn/ui button |
| `src/shared` | Typed channel and response contracts |
| `backend/local_backend` | JSON-RPC dispatcher, Pydantic AI agents, and in-memory task manager |
| `scripts` | Development launcher, Vite builds, and CPython staging |

Electron accepts IPC only from the app window's main frame at the expected URL. The renderer enables context isolation and sandboxing. Node.js integration is disabled. Production assets are served from an allowlisted app protocol with a restrictive content security policy. [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security)

The backend uses newline-delimited UTF-8 JSON-RPC on stdio. `tasks.list` returns pages by offset, `tasks.get` looks up one task, and `tasks.cancel` cancels a queued or running task. The backend pushes full task snapshots in `tasks.updated` notifications whenever state or progress changes.

The transport bounds frame size and pending requests, correlates replies by UUID, and applies request timeouts. If Python exits, Electron rejects outstanding requests and starts a new process on the next call. App shutdown closes stdin first and escalates to termination if Python stalls. Both processes emit JSON logs to stderr.


## AG-UI and A2UI

With **Offline demo** selected, send `a2ui demo` in chat. The agent streams a short introduction and calls `ask_in_chat`, which displays a task-review card with a table, a text field, and a submit button. Enter an answer and select **Submit** to resume the same run and see the agent confirm what you entered. **Stop run** cancels an active or queued run, including one waiting for input.

- Electron sends AG-UI 1.0 `RunAgentInput` in `chat.run`. Pydantic AI's `AGUIAdapter` translates native agent events into AG-UI events, which flow through the existing stdio transport as `chat.event` notifications. Electron validates each event against the official AG-UI schema and routes it to its originating turn. The backend retains conversation history and emits lifecycle, text, tool lifecycle, and run state events. Raw tool arguments, tool results, and reasoning stay in Python. Providers without native streaming return final text. [Pydantic AI AG-UI integration](https://pydantic.dev/docs/ai/integrations/ui/ag-ui/) · [AG-UI event reference](https://docs.ag-ui.com/concepts/events)
- Separate conversations can run concurrently. Turns within a conversation queue in order so each run sees the latest committed history. `chat.cancel` and `chat.action` address an active run by thread and run ID. A run has up to three minutes to finish, including any time waiting in the queue or for input. Successful replies and existing checklists are durable. In-progress A2UI forms live only for their run.
- The `openassistant.a2ui` custom event carries A2UI 1.0 messages. The renderer validates a bounded message batch with `src/renderer/a2ui-schema.ts` and the official message processor before the React renderer mounts it. The local catalog allows cards, tables, text fields, and buttons, with a single answer binding. Button submissions go through the Electron bridge and are checked again in Python against the active run, expected surface, component, and action. [Official A2UI React renderer](https://github.com/a2ui-project/a2ui/tree/main/typescript/renderers/react)
- To extend the catalog, add a schema and allowed wire shape in `a2ui-schema.ts` and a design-system implementation in `a2ui-catalog.tsx`. Generate matching A2UI messages from a typed tool in `backend/local_backend/agents/chat`. For each new interaction, add a bounded request schema and a handler tied to the state and surface the agent issued. Extend the catalog validation and supervisor tests alongside the new interaction.
