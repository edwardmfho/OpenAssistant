# Build a Debian package

OpenAssistant creates a `.deb` package with Electron Forge. Build it on a native Linux machine or Linux runner that matches the CPU architecture you want to ship. The packaging hook builds the app and stages its Python backend automatically.

## Prerequisites

- glibc-based Linux (for example, Ubuntu or Debian)
- Node.js 22.17+ on the 22.x line or Node.js 24+
- [uv](https://docs.astral.sh/uv/)
- The Linux system libraries needed by Electron, including GTK, NSS, and ALSA
- A graphical Linux session for running the packaged app

## Build

From the repository root, install the project dependencies and make the package:

```sh
npm install
uv sync --project backend --locked
npm run make
```

Electron Forge runs the production build and Python staging step as part of packaging. The build runner needs network access to retrieve build dependencies and the managed Python runtime. To build with Google Workspace support, set `OPENASSISTANT_GOOGLE_OAUTH_CLIENT` to the absolute path of your desktop OAuth client JSON before running `npm run make`.

The Debian package is written under `out/make/deb/`. To print its exact path:

```sh
find out/make/deb -type f -name '*.deb' -print
```

Build on the target Linux CPU architecture. Forge rejects cross-platform or cross-architecture packaging; use a matching native runner for each architecture you distribute.

## Install and launch

Install the package with apt, replacing the filename with the path printed above:

```sh
sudo apt install ./out/make/deb/x64/openassistant_0.1.0_amd64.deb
```

You can also open the `.deb` in your desktop package installer. After installation, launch **OpenAssistant** from your applications menu. The installed app does not need Node.js, Python, or uv; these are only needed to build the package.

## Troubleshooting

- If Electron reports missing shared libraries, install the required GTK, NSS, ALSA, and other Electron runtime libraries for your distribution.
- If the Python staging step fails while downloading dependencies or the managed Python runtime, check the runner's network access and retry `npm run make`.
- If packaging reports that the runner does not match the target OS or CPU, run the build on a native Linux runner for that target.

See [README.md](README.md) for development, testing, and other distribution details.
