# AGENTS.md

## Repository purpose

This repository hosts several independent projects. Each project gets its own folder at the repository root (for example `my-app/`, `another-project/`). Do not mix files from different projects in the same folder.

## Tech stack

- **Language:** JavaScript (not TypeScript unless a project explicitly requires it).
- **Server runtime:** [Bun](https://bun.sh) (`bun`). Use Bun for running the server, installing dependencies, and running scripts.
- **Package manager:** `bun install` / `bun add` / `bun remove`. Commit the resulting `bun.lock` (or `bun.lockb`) file for each project.

## Git workflow

- Work on the `main` branch; do not create feature branches unless asked.
- After completing any work, stage all changes, commit them, and push to `origin main`.

```sh
git add -A
git commit -m "<concise description of the change>"
git push origin main
```

- Keep commit messages short and descriptive of what changed.
- Never commit secrets. `.env` files and `node_modules/` are already ignored at the repository root.

## Adding a new project

1. Create a new folder at the repository root, named after the project.
2. Initialise it as a Bun project (`bun init`) and keep all of that project's files inside its folder.
3. Give each project its own `package.json` with a `dev` script for the server.
4. Document anything project-specific in a `README.md` inside the project folder.
5. Commit and push to `main`.
