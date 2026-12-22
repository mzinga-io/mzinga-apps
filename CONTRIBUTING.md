# Contributing Guide

Welcome, and thank you for considering contributing to this project! 💖  
We appreciate all contributions — code, documentation, feedback, and more.

---

## 👣 Getting Started

If you're new to open source or unsure where to begin:

- Check out our [good first issues](https://github.com/mzinga-io/mzinga-apps/labels/good%20first%20issue) – perfect if you're just getting started!
- Looking to help out? See our [help wanted issues](https://github.com/mzinga-io/mzinga-apps/labels/help%20wanted)
- Or [contact us](mailto:contact@mzinga.io) — we’re happy to guide you!

Once you find an issue to work on, comment with something like:
> "I'd like to work on this"  
This helps avoid duplication and ensures you get support.

---

## 🛠️ How You Can Contribute

We welcome many types of contributions:

- 💡 New features or improvements
- 🐛 Bug fixes
- 📚 Documentation updates
- 🧪 Tests or CI/CD enhancements
- 🎨 UI or design suggestions
- 📣 Blog posts or community engagement

Not all contributions require a pull request — feel free to reach out!

---

## 🔁 Pull Request Process

1. Fork the repository
2. Create a new branch: `git checkout -b feature/my-feature`
3. Commit your changes
4. Push to your fork and open a pull request

We review all PRs and provide feedback as needed. Please be patient and respectful during the process.

---

## 🧪 Tests

- `npm run test:unit` needs nothing else running.
- `npm run test:integration` needs a running API, MongoDB and RabbitMQ. CI starts them for every pull request (`.github/workflows/docker.yaml`, job `integration`).
- `npm run test:browser` checks the backoffice in Chromium with [Playwright](https://playwright.dev/): login, custom entities and the permissions page. It needs a running backoffice and an admin of it:

  ```bash
  npx playwright install chromium # once
  BACKOFFICE_URL=http://localhost:3000 CI_ADMIN_EMAIL=admin@example.com CI_ADMIN_PASSWORD=[PASSWORD] npm run test:browser
  ```

The integration and browser tests create and delete data: run them only against a throwaway database. The browser tests try a wrong password once per run, which counts towards the lock of that account.

---

## ✅ Pull Request Checklist

Before submitting:

- [ ] Code compiles and passes all tests
- [ ] Linting and formatting applied
- [ ] Changes documented (README, docstrings, etc.)
- [ ] Commits are signed (see below)
- [ ] The PR description explains **why** the change is needed

---

## ✍️ Sign Your Commits (DCO)

We require that all commits are signed to acknowledge your rights to contribute.

Use the `-s` flag when committing:

```bash
git commit -s -m "Add my awesome feature"
