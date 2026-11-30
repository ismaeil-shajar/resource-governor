# Security

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting: **Security › Report a vulnerability** on this
repository. Include what you found, how to reproduce it, and the impact. You'll get an answer within a week; fixes
are released as soon as possible and credited to you unless you prefer otherwise.

## What Resource Governor can do on your Mac

It is a powerful local tool, so its boundaries matter:

- It **reads** process lists, open ports, working folders, git branches, Docker containers and folder sizes.
- It can **signal processes** (stop, kill, suspend), **quit apps**, **stop containers**, and **move folders to the
  Trash** — only when you (or an agent using `gov`) ask, and only for items it listed itself.
- It never needs `sudo`, runs as your user, and makes **no network connections** other than to `127.0.0.1`.

## How it is protected

- The service listens on `127.0.0.1` only and rejects requests whose `Host` header isn't a loopback name
  (DNS-rebinding guard).
- Every API call needs a random 256-bit bearer token, compared in constant time, stored in
  `~/Library/Application Support/ResourceGovernor/token` with mode `0600` (the folder is `0700`, files are created
  with umask `077`).
- The browser add-on uses a separate key that can only report tabs and fetch tab commands.
- System processes (launchd, WindowServer, `/System`, security agents) and Governor itself can't be signalled.
- Shared test databases bind to `127.0.0.1` with random passwords kept in a `0600` file.

## Scope

In scope: the daemon, CLI, app, Claude plugin and browser add-on in this repository. Out of scope: issues that need
an attacker who already runs code as your user (they could read the token file anyway).
