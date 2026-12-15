# Contributing to PlayCanvas Editor Frontend

Thank you for your interest in contributing to the PlayCanvas Editor Frontend! This guide will help you get started with contributing to this project.

Looking for ideas? Check out issues under the [good first issue](https://github.com/playcanvas/editor/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22) label or create an issue to start a conversation. The [Forum](https://playcanvas.com) is a good place to discuss ideas with the community as well. It strongly advised to create an issue or community post when suggesting major changes or add significant features to get advice on how to approach it.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Getting Started](#getting-started)
- [Development Setup](#development-setup)
- [Project Structure](#project-structure)
- [Development Workflow](#development-workflow)
- [Coding Standards](#coding-standards)
- [Testing](#testing)
- [Submitting Changes](#submitting-changes)
- [Reporting Issues](#reporting-issues)
- [Getting Help](#getting-help)

## Code of Conduct

By participating in this project, you are expected to uphold our Code of Conduct. Please be respectful and constructive in all interactions.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 18 or later
- [Git](https://git-scm.com/)
- A GitHub account

### Development Setup

1. **Fork the repository** on GitHub
2. **Clone your fork** locally:

    ```bash
    git clone https://github.com/YOUR_USERNAME/editor.git
    cd editor
    ```

3. **Add the upstream remote**:

    ```bash
    git remote add upstream https://github.com/playcanvas/editor.git
    ```

4. **Install dependencies**:

    ```bash
    npm install
    ```

5. **Start the development server**:

    ```bash
    npm run develop
    ```

6. **Test the local build** by visiting PlayCanvas Editor with the query parameter:
    ```
    https://playcanvas.com/editor/project/YOUR_PROJECT_ID?use_local_frontend
    ```

## Project Structure

The project is organized as follows:

```
editor/
├── src/                   # Source code
│   ├── editor/            # Main editor functionality
│   ├── code-editor/       # Code editor components
│   ├── common/            # Shared utilities
│   ├── core/              # Core editor systems
│   ├── launch/            # Launch page functionality
│   ├── projects/          # Projects page functionality
│   └── plugins/           # Editor plugins
├── sass/                  # SCSS stylesheets
│   ├── editor/            # Editor-specific styles
│   ├── pcui/              # PCUI component styles
│   └── common/            # Shared styles
├── test/                  # Test files
├── modules/               # Additional modules
└── dist/                  # Built files (generated)
```

## Development Workflow

### Branch Management

1. **Create a feature branch** from `main`:

    ```bash
    git checkout -b feat/your-feature-name
    ```

2. **Keep your branch up to date**:
    ```bash
    git fetch upstream
    git rebase upstream/main
    ```

### Making Changes

1. **Write clear, concise commit messages**:

    ```
    feat: add new asset inspector component

    - Add support for custom asset types
    - Improve preview functionality
    - Update related documentation
    ```

2. **Test your changes** thoroughly:

    ```bash
    npm test
    npm run lint
    npm run fmt
    npm run typecheck
    ```

3. **Build the project** to ensure everything compiles:
    ```bash
    npm run build
    ```

## Coding Standards

### JavaScript/TypeScript

- Follow the existing ESLint configuration (`@playcanvas/eslint-config`)
- Use TypeScript for new files where applicable
- Prefer modern ES6+ syntax
- Use meaningful variable and function names
- Add JSDoc comments for public APIs

### CSS/SCSS

- Follow the existing Stylelint configuration
- Use BEM methodology for CSS class naming
- Organize styles by component/feature
- Use SCSS variables for consistent theming

### Code Formatting

The project uses ESLint for JavaScript/TypeScript and Stylelint for CSS/SCSS. Run the linters before committing:

```bash
npm run lint
```

## Testing

### Running Tests

Tests live in `test/`:

- `test/unit/` holds Mocha unit tests, laid out like `src/`
- `test/e2e/` holds the Playwright end-to-end suite

```bash
npm test                 # unit tests
npm run test:coverage    # unit tests with coverage minimums, as CI runs them
npm run build && PC_BACKEND=offline npm run test:e2e   # e2e against the offline backend
```

CI runs lint, typecheck, unit tests with coverage and the offline e2e suite (Chromium and Firefox) on every pull request. [test/e2e/README.md](../test/e2e/README.md) covers running against a real backend.

### Writing Tests

- Unit tests cover logic with stable inputs and outputs: the local backend, shared helpers and the Editor API. Assert on return values, emitted ops and API state, not internal calls.
- Editor API tests that need browser globals call `useDom()` from `test/unit/editor-api/api/dom.ts`.
- Leave panels, pickers and the viewport to the e2e suite. [test/e2e/README.md](../test/e2e/README.md#writing-tests) describes its fixtures and page objects.

## Submitting Changes

### Pull Request Process

1. **Push your branch** to your fork:

    ```bash
    git push origin feat/your-feature-name
    ```

2. **Create a Pull Request** on GitHub with:
    - Clear title describing the change
    - Detailed description of what was changed and why
    - Screenshots or GIFs for UI changes
    - Reference to any related issues

3. **Respond to feedback** promptly and make requested changes

4. **Ensure CI passes** - all tests and linting must pass

### Pull Request Guidelines

- Keep PRs focused and atomic (one feature/fix per PR)
- Consider the scope of the feature (wider application = more risk)
- Include tests for new functionality
- Update documentation as needed
- Ensure backward compatibility when possible
- Follow the existing code style and patterns
- Reuse existing functionality over reimplementation when possible

## Reporting Issues

When reporting bugs or requesting features:

1. **Check existing issues** first to avoid duplicates
2. **Use the issue templates** when available
3. **Provide detailed information**:
    - Steps to reproduce (for bugs)
    - Expected vs actual behavior
    - Browser and OS information
    - Relevant console errors or logs
    - Screenshots or recordings when helpful

## Getting Help

- **GitHub Issues**: For bug reports and feature requests
- **Discussions**: For questions and general discussion
- **PlayCanvas Forum**: https://forum.playcanvas.com
- **Discord**: Join the PlayCanvas community Discord

## Development Tips

### Useful Commands

```bash
# Development with hot reload
npm run develop

# Build for production
npm run build

# Watch and rebuild CSS only
npm run watch:css

# Watch and rebuild JavaScript only
npm run watch:js

# Run linting
npm run lint

# Check formatting
npm run fmt

# Type checking
npm run typecheck

# Serve built files
npm run serve
```

### Editor Integration

- The Editor Frontend integrates with the PlayCanvas platform
- Test changes using the `?use_local_frontend` parameter
- Be mindful of backward compatibility with existing projects

### Performance Considerations

- The Editor handles large scenes and many assets
- Consider performance impact of changes
- Use browser dev tools to profile changes
- Test with complex projects when possible

## Release Process

`main` contains development for the next minor release. Each minor release creates a
`release-X.Y` branch from `main` and advances `main` to the following minor version.
Releases use `vX.Y.Z` tags.

Bug fixes should normally land on `main` first. Label a fix `release: next patch` to
ship it in the next patch release; the release job backports it to the current release
branch in a separate PR. Patch releases contain selected fixes rather than unreleased
features from `main`. CI and the label-triggered test suite support both development
and release branches.

Test images are published for each commit on those branches. The `latest` image
tag follows `main`; release branches publish only their commit tags.

Releases are handled by the maintainers. Contributors should:

- Ensure changes are well-tested
- Update version numbers only when instructed
- Follow semantic versioning principles
- Document breaking changes clearly

## Recognition

Contributors will be recognized in release notes and the project's contributor list. We appreciate all forms of contribution, from code to documentation to issue reports.

Thank you for contributing to PlayCanvas Editor Frontend! 🎮
