# Repository Guidelines

## Project Structure

- `src/main/` owns the Electron window, local asset protocol, IPC validation, and Python process supervision. `src/preload/` exposes the sandboxed bridge, and `src/shared/ipc.ts` defines typed IPC contracts.
- `src/renderer/` contains the React UI, Tailwind styles, and shared UI components. The root `design.pen` contains the design reference.
- `backend/local_backend/` contains the Python JSON-RPC dispatcher, agents, and task services. `backend/bootstrap.py` starts the backend. `scripts/` handles local development, builds, and Python staging.

## Setup and Development

Use Node.js 22.17+ on the 22.x line or Node.js 24+, and install uv. From the repository root, run `npm install` and `uv sync --project backend --locked`.

- `npm start` launches Electron and Vite with renderer hot reload. Restart after changing main, preload, or Python code.
- `npm run typecheck` checks TypeScript. `npm run build` generates production bundles in `dist/`.
- `npm run package` creates an unpacked app. `npm run make` creates a distributable ZIP. Run packaging on the target OS and architecture.

## Coding Style

Use two-space indentation, single quotes, and semicolon-free statements in TypeScript. Follow existing camelCase names for functions and variables, and PascalCase for React components and types. Use four-space indentation, snake_case functions and modules, and type annotations in Python. Keep IPC types aligned with the preload bridge and Python RPC payloads.

## Testing

Run `npm test` for Vitest, with colocated `*.test.ts` files such as `src/main/backend.test.ts`. The supervisor tests require the backend virtual environment. Run `npm run test:python` for pytest, with `test_*.py` modules in `backend/tests/`. Use the offline demo model for deterministic chat and task tests.

## Commits and Pull Requests

Use short, imperative commit subjects. In pull requests, describe the behavior change and list the checks you ran. Link the relevant issue when available and include screenshots for visible UI changes.
